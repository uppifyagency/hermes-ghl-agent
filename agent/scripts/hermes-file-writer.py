#!/usr/bin/env python3
"""Run installed Hermes in process with an exact-file read/write capability, or structured authoring."""

import argparse
import copy
import hashlib
import importlib
import json
import os
import re
from pathlib import Path
import runpy
import stat
import sys
import traceback
from uuid import uuid4
from contextlib import contextmanager
from threading import RLock


TOOLS = frozenset({"read_file", "write_file"})
MAX_BYTES = 4 * 1024 * 1024
_UNCHECKED = object()
# Exit code when the agent was never built: no model request was made, so the author attempt is
# lost to infrastructure (runtime.mjs maps it to failureKind "startup").
AGENT_NOT_STARTED = 3
_FRAGMENTS = runpy.run_path(str(Path(__file__).with_name("authoring-fragments.py")))


class CheckpointDurabilityUncertain(OSError):
    def __init__(self, path, digest, error):
        super().__init__(str(error))
        self.path = path
        self.digest = digest


class FileCapability:
    def __init__(self, reads, writes, cwd=None, access_log=None, structured_spec_binding=None, repair_requirements=None):
        self.audit = None
        self.structured_spec_binding = (_FRAGMENTS["binding_value"](structured_spec_binding)
                                        if structured_spec_binding is not None else None)
        if repair_requirements is not None:
            if self.structured_spec_binding is None:
                raise ValueError("Requirement repair scope requires structured authoring")
            if not isinstance(repair_requirements, list) or any(
                    not isinstance(ident, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}", ident)
                    for ident in repair_requirements) or len(set(repair_requirements)) != len(repair_requirements):
                raise ValueError("Requirement repair scope must be an array of unique requirement ids")
        self.repair_requirements = frozenset(repair_requirements) if repair_requirements is not None else None
        self.tools = (frozenset({"read_file", "propose_requirement", "finish_authoring"})
                      if self.structured_spec_binding is not None else TOOLS)
        self._structured_lock = RLock()
        self.cwd = os.path.abspath(cwd or os.getcwd())
        self.writes = frozenset(self.normalize(path) for path in writes)
        self.reads = frozenset(self.normalize(path) for path in reads) | self.writes
        if not self.writes:
            raise ValueError("At least one exact --allow-write file is required")
        if self.structured_spec_binding is not None and len(self.writes) != 1:
            raise ValueError("Structured authoring requires exactly one output")
        for path in self.reads:
            self.check_ancestors(path)

        if access_log:
            self.access_log = self.normalize(access_log)
            self.audit = FileCapability([], [self.access_log], cwd=self.cwd)

    def normalize(self, path):
        if not isinstance(path, str) or not path or "\x00" in path:
            raise ValueError("A nonempty file path is required")
        expanded = os.path.expanduser(path)
        return os.path.abspath(os.path.join(self.cwd, expanded))

    @staticmethod
    def check_ancestors(path):
        for component in [Path(path), *Path(path).parents]:
            try:
                entry = component.lstat()
            except FileNotFoundError:
                continue
            if stat.S_ISLNK(entry.st_mode):
                raise PermissionError("Symlink paths and ancestors are not allowed")

    def authorize(self, path, write=False):
        normalized = self.normalize(path)
        if normalized not in (self.writes if write else self.reads):
            raise PermissionError("File is outside the exact authoring capability")
        self.check_ancestors(normalized)
        return normalized

    @contextmanager
    def parent_directory(self, path, write=False):
        normalized = self.authorize(path, write)
        parts = Path(normalized).parts
        parent = os.open(parts[0], os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            for part in parts[1:-1]:
                child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
                os.close(parent)
                parent = child
            yield parent, parts[-1], normalized
        finally:
            os.close(parent)

    @contextmanager
    def open_file(self, path, write=False, append=False):
        with self.parent_directory(path, write) as (parent, name, normalized):
            flags = os.O_NOFOLLOW | os.O_NONBLOCK | (os.O_WRONLY | os.O_CREAT if write else os.O_RDONLY)
            if append:
                flags |= os.O_APPEND
            fd = os.open(name, flags, 0o600, dir_fd=parent)
            try:
                entry = os.fstat(fd)
                if not stat.S_ISREG(entry.st_mode) or entry.st_nlink != 1:
                    raise PermissionError("Only single-link regular files are allowed")
                yield fd, normalized
            finally:
                os.close(fd)

    def read_text(self, path):
        with self.open_file(path) as (fd, _):
            with os.fdopen(os.dup(fd), "r", encoding="utf-8") as stream:
                content = stream.read(MAX_BYTES + 1)
            if len(content.encode("utf-8")) > MAX_BYTES:
                raise ValueError("File exceeds the authoring size limit")
            return content

    def write_text(self, path, content, expected_sha256=_UNCHECKED):
        if not isinstance(content, str):
            raise ValueError("content must be a string")
        encoded = content.encode("utf-8")
        if len(encoded) > MAX_BYTES:
            raise ValueError("File exceeds the authoring size limit")
        if Path(path).suffix.lower() == ".json":
            def unique_object(pairs):
                result = {}
                for key, value in pairs:
                    if key in result:
                        raise ValueError(f"Duplicate JSON key: {key}")
                    result[key] = value
                return result

            def invalid_constant(value):
                raise ValueError(f"Invalid JSON constant: {value}")

            value = json.loads(content, object_pairs_hook=unique_object, parse_constant=invalid_constant)
            if not isinstance(value, dict):
                raise ValueError("Authoring JSON output must be an object")
        with self.parent_directory(path, write=True) as (parent, name, normalized):
            def target_entry():
                try:
                    entry = os.stat(name, dir_fd=parent, follow_symlinks=False)
                except FileNotFoundError:
                    return None
                if not stat.S_ISREG(entry.st_mode) or entry.st_nlink != 1:
                    raise PermissionError("Only single-link regular files are allowed")
                return (entry.st_dev, entry.st_ino, entry.st_mtime_ns, entry.st_size)

            before = target_entry()
            if expected_sha256 is not _UNCHECKED:
                current = hashlib.sha256(self.read_text(normalized).encode("utf-8")).hexdigest() if before else None
                if current != expected_sha256:
                    raise PermissionError("Checkpoint changed before structured save")
            staging = f".{name}.{uuid4().hex}.pending"
            fd = os.open(staging, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
            try:
                with os.fdopen(fd, "wb") as stream:
                    stream.write(encoded)
                    stream.flush()
                    os.fsync(stream.fileno())
                if target_entry() != before:
                    raise PermissionError("Output changed during checkpoint save")
                os.replace(staging, name, src_dir_fd=parent, dst_dir_fd=parent)
                try:
                    os.fsync(parent)
                except OSError as error:
                    raise CheckpointDurabilityUncertain(normalized, hashlib.sha256(encoded).hexdigest(), error) from error
            finally:
                try:
                    os.unlink(staging, dir_fd=parent)
                except FileNotFoundError:
                    pass
        return {"path": normalized, "verified": True, "sha256": hashlib.sha256(encoded).hexdigest()}

    def structured_dispatch(self, name, args):
        with self._structured_lock:
            output = next(iter(self.writes))
            try:
                content = self.read_text(output)
            except FileNotFoundError:
                content = None
            value = json.loads(content) if content is not None else None
            binding = self.structured_spec_binding
            spec = _FRAGMENTS["load_spec"](binding, value)
            if name == "propose_requirement":
                if self.repair_requirements is not None and args.get("id") in spec["authoring_progress"]["fragments"] \
                        and args["id"] not in self.repair_requirements:
                    raise PermissionError("Requirement outside the runner repair scope: " + args["id"])
                spec, digest = _FRAGMENTS["propose"](binding, spec, args)
                extra = {"requirementId": args["id"], "revision": digest}
            else:
                spec = _FRAGMENTS["finish"](binding, spec, args)
                extra = {"complete": True}
            expected = hashlib.sha256(content.encode("utf-8")).hexdigest() if content is not None else None
            content = json.dumps(spec, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False) + "\n"
            result = self.write_text(output, content, expected_sha256=expected)
            return {**result, **extra}

    def dispatch(self, name, args, **_kwargs):
        try:
            if name not in self.tools:
                raise PermissionError("Only " + ", ".join(sorted(self.tools)) + " are available")
            if not isinstance(args, dict):
                raise ValueError("Tool arguments must be an object")
            if self.structured_spec_binding is not None and name != "read_file":
                return json.dumps(self.structured_dispatch(name, args), ensure_ascii=False)
            path = self.authorize(args.get("path"), write=name != "read_file")
            if name == "read_file":
                offset, limit = args.get("offset", 1), args.get("limit", 2000)
                if type(offset) is not int or offset < 1 or type(limit) is not int or not 1 <= limit <= 2000:
                    raise ValueError("offset >= 1 and 1 <= limit <= 2000 are required")
                text = self.read_text(path)
                lines = text.splitlines()
                selected = lines[offset - 1:offset - 1 + limit]
                if self.audit:
                    record = {"path": path, "offset": offset, "lines": len(selected), "total_lines": len(lines),
                              "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest()}
                    with self.audit.open_file(self.access_log, write=True, append=True) as (fd, _):
                        os.write(fd, (json.dumps(record) + "\n").encode("utf-8"))
                        os.fsync(fd)
                numbered = [f"{offset + index}|{line}" for index, line in enumerate(selected)]
                result = {"path": path, "content": "\n".join(numbered), "total_lines": len(lines)}
                if offset - 1 + limit < len(lines):
                    result["next_offset"] = offset + limit
            else:
                result = self.write_text(path, args.get("content"))
            return json.dumps(result, ensure_ascii=False)
        except CheckpointDurabilityUncertain as error:
            return json.dumps({"path": error.path, "error": str(error),
                               "error_type": "checkpoint_durability_uncertain",
                               "outcome": "replaced_not_durability_confirmed", "expected_sha256": error.digest})
        except (OSError, ValueError, PermissionError) as error:
            return json.dumps({"error": str(error), "error_type": "file_capability_denied"})


def install_capability(policy):
    plugins = importlib.import_module("hermes_cli.plugins")
    plugins.discover_plugins = lambda *args, **kwargs: None
    plugins.start_background_plugin_discovery = lambda *args, **kwargs: None
    mcp = importlib.import_module("hermes_cli.mcp_startup")
    mcp.set_mcp_server_filter = lambda *args, **kwargs: []
    mcp.get_mcp_server_filter = lambda: []
    mcp.start_background_mcp_discovery = lambda *args, **kwargs: None
    model_tools = importlib.import_module("model_tools")
    registry = importlib.import_module("tools.registry").registry
    if policy.structured_spec_binding is not None:
        base = registry.get_entry("read_file")
        if base is None:
            raise RuntimeError("Installed Hermes lacks the required read_file tool")
        entries = {"read_file": base}
        for name, schema in (("propose_requirement", _FRAGMENTS["PROPOSAL_SCHEMA"]),
                             ("finish_authoring", _FRAGMENTS["FINISH_SCHEMA"])):
            entry = copy.copy(base)
            entry.name = name
            entry.schema = copy.deepcopy(schema)
            entries[name] = entry
    else:
        entries = {name: registry.get_entry(name) for name in TOOLS}
        if any(entry is None for entry in entries.values()):
            raise RuntimeError("Installed Hermes lacks a required file tool; refusing to launch")
    for name, entry in entries.items():
        entry.handler = lambda args, _name=name, **kwargs: policy.dispatch(_name, args, **kwargs)
        entry.is_async = False
        entry.check_fn = None
        entry.dynamic_schema_overrides = None
        entry.schema = copy.deepcopy(entry.schema)
        if name in ("propose_requirement", "finish_authoring"):
            continue
        entry.schema["description"] = (
            "Exact-file capability only. " +
            ("Read an explicitly allowed UTF-8 file." if name == "read_file" else
             "Write an explicitly allowed output file.")
        )
    registry.get_entry = lambda name, **kwargs: entries.get(name)
    registry._snapshot_entries = lambda *args, **kwargs: list(entries.values())
    registry.get_all_tool_names = lambda: sorted(policy.tools)
    registry.dispatch = policy.dispatch

    def definitions(*args, **kwargs):
        return [{"type": "function", "function": copy.deepcopy(entries[name].schema)} for name in sorted(policy.tools)]

    registry.get_definitions = definitions
    model_tools.get_tool_definitions = definitions
    model_tools._select_tool_names = lambda *args, **kwargs: set(policy.tools)
    model_tools._last_resolved_tool_names = sorted(policy.tools)
    model_tools.handle_function_call = lambda name, args, *extra, **kwargs: policy.dispatch(name, args, **kwargs)
    return definitions()


def chat_arguments(args):
    """The bounded chat flags runtime.mjs builds; anything else is refused, never forwarded."""
    parser = argparse.ArgumentParser(prog="hermes-file-writer --", add_help=False)
    parser.add_argument("command", choices=["chat"])
    parser.add_argument("-p", "--profile")
    parser.add_argument("--oneshot", action="store_true")
    parser.add_argument("--quiet", action="store_true")
    parser.add_argument("--ignore-rules", action="store_true")
    parser.add_argument("--source")
    parser.add_argument("--toolsets", choices=["file"], default="file")
    parser.add_argument("--max-turns", type=int, required=True)
    parser.add_argument("--run-budget", type=float, required=True)
    parser.add_argument("--provider", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--reasoning")
    parser.add_argument("--in", dest="cwd", required=True)
    parser.add_argument("--query-file", required=True)
    chat = parser.parse_args(args[1:] if args[:1] == ["--"] else args)
    if chat.max_turns < 1 or chat.run_budget <= 0:
        raise ValueError("--max-turns and --run-budget must be positive")
    return chat


def build_confined_agent(policy, chat):
    """Build the agent in this process, where install_capability holds, and return it with the
    list where its request checks record a violation.

    Hermes runs every CLI chat in the gateway, out of reach of this registry, and 0.23 removed the
    in-process one-shot runner (hermes-agent 936f3465f8). The writer builds the agent the way that
    runner did (936f3465f8^:hermes_cli/oneshot.py, _run_agent), with the bounds the CLI used to
    apply. An agent that offers, or a request that carries, a tool outside policy.tools fails.
    """
    run_agent = importlib.import_module("run_agent")
    load_config = importlib.import_module("hermes_cli.config").load_config
    resolve_runtime = importlib.import_module("hermes_cli.runtime_provider").resolve_runtime_with_fallback
    fallback_chain = importlib.import_module("hermes_cli.fallback_config").get_fallback_chain
    constants = importlib.import_module("hermes_constants")
    expected = sorted(policy.tools)
    violations = []

    def offered(tools):
        return sorted((tool.get("function") or {}).get("name") for tool in tools or [])

    def refuse(reason):
        violations.append(reason)
        raise RuntimeError(reason)

    class ConfinedAgent(run_agent.AIAgent):
        def __init__(self, **kwargs):
            super().__init__(**kwargs)
            if offered(self.tools) != expected:
                refuse(f"agent tools {offered(self.tools)} differ from the capability {expected}")
            if getattr(self, "api_mode", None) == "codex_app_server":
                refuse("codex_app_server runs its own tools outside the capability")

        def _build_api_kwargs(self, api_messages, tools_for_api=None, **kwargs):
            tools = offered(self.tools if tools_for_api is None else tools_for_api)
            if not set(tools) <= policy.tools:
                refuse(f"request tools {tools} exceed the capability {expected}")
            if tools_for_api is None:
                return super()._build_api_kwargs(api_messages, **kwargs)
            return super()._build_api_kwargs(api_messages, tools_for_api=tools_for_api, **kwargs)

    if chat.ignore_rules:
        os.environ["HERMES_IGNORE_RULES"] = "1"
    if chat.source:
        os.environ["HERMES_SESSION_SOURCE"] = chat.source
        os.environ["HERMES_SESSION_SOURCE_EXPLICIT"] = "1"
    if os.environ.get("TERMINAL_CWD", "").strip():
        os.environ["TERMINAL_CWD"] = chat.cwd
    config = load_config()
    runtime, fallback = resolve_runtime(config, requested=chat.provider, target_model=chat.model)
    model = fallback["model"] if fallback else chat.model
    chain = fallback_chain(config) or None
    # Su stderr, quindi nel log del chiamante: il modello scelto prima di costruire l'agente; un ripiego successivo lo dice la riga a fine sessione.
    print(f"hermes-file-writer: modello {model} (richiesto {chat.model}), provider {runtime.get('provider')}, "
          f"ripieghi configurati {len(chain or [])}", file=sys.stderr)
    reasoning = constants.resolve_reasoning_config(config, model)
    if chat.reasoning:
        reasoning = constants.parse_reasoning_effort(chat.reasoning)
        if reasoning is None:
            raise ValueError(f"Unknown --reasoning {chat.reasoning!r}")
    agent = ConfinedAgent(
        api_key=runtime.get("api_key"), base_url=runtime.get("base_url"), provider=runtime.get("provider"),
        requested_provider=runtime.get("requested_provider"), api_mode=runtime.get("api_mode"), model=model,
        credential_pool=runtime.get("credential_pool"), request_overrides=runtime.get("request_overrides"),
        fallback_model=chain, reasoning_config=reasoning,
        enabled_toolsets=[chat.toolsets], quiet_mode=True, platform="cli",
        max_iterations=chat.max_turns, run_budget_seconds=chat.run_budget, cwd=chat.cwd,
        skip_context_files=chat.ignore_rules, skip_memory=chat.ignore_rules, skip_background_review=True)
    return agent, violations


def converse(agent, violations, prompt):
    """One conversation; 0 only for a completed turn with a final response."""
    try:
        result = agent.run_conversation(prompt)
    finally:
        # Hermes puo' passare a un ripiego durante la sessione: qui c'e' il modello che ha risposto per ultimo.
        print(f"hermes-file-writer: a fine sessione modello {getattr(agent, 'model', '?')}, provider {getattr(agent, 'provider', '?')}, "
              f"ripiego attivato {getattr(agent, '_fallback_activated', '?')}", file=sys.stderr)
        agent.close()
    if violations:
        raise RuntimeError("Hermes agent left the file capability: " + violations[0])
    response = result.get("final_response") or ""
    print(response)
    finished = result.get("completed") is not False and not any(
        result.get(key) for key in ("failed", "partial", "interrupted"))
    return 0 if finished and response.strip() else 1


def ensure_installed_runtime(root, argv, profile=None):
    launchers = importlib.import_module("hermes_cli._launchers")
    selected = launchers.resolve_store_python(root)
    if selected is not None and Path(selected).resolve() != Path(sys.executable).resolve():
        os.execv(str(selected), [str(selected), "-I", str(Path(__file__).resolve()), *argv])
        raise RuntimeError("Managed interpreter handoff unexpectedly returned")
    if profile:
        os.environ["HERMES_HOME"] = importlib.import_module("hermes_cli.profiles").resolve_profile_env(profile)
    os.environ["HERMES_DISABLE_LAZY_INSTALLS"] = "1"
    importlib.import_module("hermes_bootstrap")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hermes-root", default=os.environ.get("GHL_HERMES_ROOT", os.path.expanduser("~/.hermes/hermes-agent")))
    parser.add_argument("--allow-read", action="append", default=[])
    parser.add_argument("--allow-write", action="append", default=[])
    parser.add_argument("--access-log", help="Private read audit; never exposed as a model-writable file")
    parser.add_argument("--repair-requirements", type=json.loads, help="Existing requirement ids the runner permits to repair")
    parser.add_argument("--structured-spec-binding", type=json.loads, help="Exact source binding for structured requirement authoring")
    parser.add_argument("--list-tools", action="store_true", help="Build the real agent and print its tools; no model call")
    parser.add_argument("hermes_args", nargs=argparse.REMAINDER)
    args = parser.parse_args(argv)
    policy = FileCapability(args.allow_read, args.allow_write, access_log=args.access_log,
                            structured_spec_binding=args.structured_spec_binding, repair_requirements=args.repair_requirements)
    root = Path(args.hermes_root).resolve(strict=True)
    if not (root / "hermes").is_file():
        raise ValueError("--hermes-root must contain the installed Hermes launcher")
    chat = chat_arguments(args.hermes_args)
    with open(chat.query_file, encoding="utf-8-sig") as stream:
        prompt = stream.read()
    if not prompt.strip():
        raise ValueError("--query-file is empty")
    sys.path.insert(0, str(root))
    try:
        ensure_installed_runtime(root, list(argv) if argv is not None else sys.argv[1:], chat.profile)
        install_capability(policy)
        agent, violations = build_confined_agent(policy, chat)
    except Exception:
        traceback.print_exc()
        print("hermes-file-writer: the agent did not start; no model request was made", file=sys.stderr)
        return AGENT_NOT_STARTED
    if args.list_tools:
        agent.close()
        tools = sorted(tool["function"]["name"] for tool in agent.tools)
        print(json.dumps({"tools": tools, "api_mode": getattr(agent, "api_mode", None)}))
        return 0
    return converse(agent, violations, prompt)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, RuntimeError) as error:
        print(f"hermes-file-writer: {error}", file=sys.stderr)
        sys.exit(2)
