"""Pure requirement fragments assembled into the existing workflow spec."""
import copy
import hashlib
import json
import re

BINDING_KEYS = ("client", "run", "source_doc", "source_sha256")
ARRAYS = ("workflows", "askai_reserve", "manual_checklist", "open_questions")
DISPOSITIONS = {"executable", "reserve", "postdraft-config", "engineering-gap", "source-deferred"}


def serialized(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def revision(value):
    return hashlib.sha256(serialized(value).encode("utf-8")).hexdigest()


def nonempty(value):
    return isinstance(value, str) and bool(value.strip())


def binding_value(binding):
    if not isinstance(binding, dict) or set(binding) != set(BINDING_KEYS) | {"sourceLines"}:
        raise ValueError("Structured spec binding fields are invalid")
    if not all(nonempty(binding.get(key)) for key in BINDING_KEYS):
        raise ValueError("Structured spec binding is incomplete")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,16}", binding["run"]):
        raise ValueError("Structured spec run is invalid")
    if not re.fullmatch(r"[a-f0-9]{64}", binding["source_sha256"]):
        raise ValueError("Structured spec source hash is invalid")
    source = binding["source_doc"]
    if source.startswith("/") or ".." in source.replace("\\", "/").split("/"):
        raise ValueError("Structured spec source path must be relative")
    if type(binding["sourceLines"]) is not int or binding["sourceLines"] < 1:
        raise ValueError("Structured spec sourceLines must be positive")
    return copy.deepcopy(binding)


def validate_proposal(args, source_lines):
    keys = {"id", "expectedRevision", "source_lines", "text", "kind", "disposition", "reason", "depends_on", "setup", *ARRAYS}
    if not isinstance(args, dict) or set(args) - keys:
        raise ValueError("Unknown requirement proposal fields")
    ident = args.get("id")
    if not isinstance(ident, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}", ident):
        raise ValueError("Requirement id is invalid")
    if "expectedRevision" not in args or (args["expectedRevision"] is not None
            and (not isinstance(args["expectedRevision"], str)
                 or not re.fullmatch(r"[a-f0-9]{64}", args["expectedRevision"]))):
        raise ValueError("expectedRevision must be null or a SHA-256 revision")
    row = {key: copy.deepcopy(value) for key, value in args.items() if key != "expectedRevision"}
    interval = row.get("source_lines")
    if not isinstance(interval, list) or len(interval) != 2 or any(type(v) is not int for v in interval) \
            or not 1 <= interval[0] <= interval[1] <= source_lines:
        raise ValueError("Requirement source_lines are outside the source")
    if not nonempty(row.get("text")) or row.get("kind") not in ("context", "requirement"):
        raise ValueError("Requirement text and kind are required")
    row.setdefault("depends_on", [])
    if not isinstance(row["depends_on"], list) or any(not nonempty(v) for v in row["depends_on"]) \
            or len(set(row["depends_on"])) != len(row["depends_on"]) or ident in row["depends_on"]:
        raise ValueError("Requirement dependencies must be unique other ids")
    row.setdefault("setup", {})
    if not isinstance(row["setup"], dict):
        raise ValueError("Requirement setup must be an object")
    for name in ARRAYS:
        row.setdefault(name, [])
        if not isinstance(row[name], list):
            raise ValueError(name + " must be an array")
    for name in ("manual_checklist", "open_questions"):
        if any(not nonempty(item) for item in row[name]):
            raise ValueError(name + " requires non-empty strings: put the source lines inside the text")
    for name in ("workflows", "askai_reserve"):
        seen = set()
        for workflow in row[name]:
            if not isinstance(workflow, dict) or not nonempty(workflow.get("name")) or workflow["name"] in seen:
                raise ValueError(name + " require unique named objects")
            seen.add(workflow["name"])
            if name == "workflows" and not isinstance(workflow.get("steps"), list):
                raise ValueError("A workflow requires structured steps")
    if row["kind"] == "context":
        if row.get("disposition") is not None or row["setup"] or any(row[k] for k in ARRAYS) or row["depends_on"]:
            raise ValueError("Context cannot carry implementation or dependencies")
    else:
        disposition = row.get("disposition")
        if disposition not in DISPOSITIONS:
            raise ValueError("Requirement disposition is invalid")
        if disposition == "executable" and not row["setup"] and not row["workflows"]:
            raise ValueError("Executable requirement needs setup or workflows")
        if disposition == "reserve" and (not row["askai_reserve"] or not nonempty(row.get("reason"))):
            raise ValueError("Reserve requirement needs reserve and reason")
        if disposition in {"postdraft-config", "engineering-gap", "source-deferred"} \
                and (not nonempty(row.get("reason")) or not row["manual_checklist"] or not row["open_questions"]):
            raise ValueError("Residual needs reason, manual_checklist and open_questions")
    serialized(row)
    return row


def add_unique(rows, value, named=False):
    identity = value.get("name") if isinstance(value, dict) and nonempty(value.get("name")) else None
    for index, previous in enumerate(rows):
        if serialized(previous) == serialized(value):
            return index
        if named and identity is not None and isinstance(previous, dict) and previous.get("name") == identity:
            raise ValueError("Conflicting shared object: " + identity)
    rows.append(copy.deepcopy(value))
    return len(rows) - 1


def pointer(key):
    return str(key).replace("~", "~0").replace("/", "~1")


def merge_setup(target, setup, prefix="/setup"):
    refs = []
    for key, value in sorted(setup.items()):
        path = prefix + "/" + pointer(key)
        if isinstance(value, (list, dict)):
            empty = [] if isinstance(value, list) else {}
            previous = target.setdefault(key, empty)
            if type(previous) is not type(value):
                raise ValueError("Conflicting setup field: " + key)
            if isinstance(value, list):
                refs.extend(path + "/" + str(add_unique(previous, asset, named=True)) for asset in value)
            else:
                refs.extend(merge_setup(previous, value, path))
        elif key in target and serialized(target[key]) != serialized(value):
            raise ValueError("Conflicting setup field: " + key)
        else:
            target[key] = copy.deepcopy(value)
            refs.append(path)
    return refs


def assemble(binding, fragments, complete=False):
    spec = {key: binding[key] for key in BINDING_KEYS}
    spec.update(setup={}, workflows=[], askai_reserve=[], manual_checklist=[], open_questions=[])
    ledger = []
    owners = {"workflows": {}, "askai_reserve": {}}
    for ident, fragment in sorted(fragments.items(), key=lambda pair: pair[1]["ordinal"]):
        row = fragment["value"]
        refs = merge_setup(spec["setup"], row["setup"])
        for collection in ARRAYS:
            for value in row[collection]:
                index = add_unique(spec[collection], value, named=collection in owners)
                refs.append("/" + collection + "/" + str(index))
                if collection in owners:
                    owners[collection].setdefault(index, []).append(row["source_lines"])
        item = {key: copy.deepcopy(row[key]) for key in ("id", "kind", "text", "source_lines", "depends_on")}
        item.update(state="accounted", refs=refs)
        for key in ("disposition", "reason"):
            if key in row:
                item[key] = row[key]
        if row["kind"] == "requirement" and row["disposition"] == "executable" \
                and not any(ref.startswith(("/setup/", "/workflows/")) for ref in refs):
            raise ValueError("Executable requirement has no concrete references")
        ledger.append(item)
    for collection, entries in owners.items():
        for index, intervals in entries.items():
            spec[collection][index].setdefault("source_section",
                "; ".join("righe " + str(start) + "-" + str(end) for start, end in intervals))
    spec["authoring_progress"] = {"version": 1, "complete": complete, "sourceLines": binding["sourceLines"],
                                 "items": ledger, "fragments": copy.deepcopy(fragments)}
    return spec


def load_spec(binding, value):
    if value is None:
        return assemble(binding, {})
    progress = value.get("authoring_progress") if isinstance(value, dict) else None
    if not isinstance(progress, dict) or not isinstance(progress.get("fragments"), dict):
        raise ValueError("Legacy checkpoint is preserved; structured authoring requires a new run")
    if any(value.get(key) != binding[key] for key in BINDING_KEYS) or type(progress.get("sourceLines")) is not int \
            or progress["sourceLines"] != binding["sourceLines"] or type(progress.get("complete")) is not bool:
        raise ValueError("Structured checkpoint binding changed")
    fragments = copy.deepcopy(progress["fragments"])
    for ident, fragment in fragments.items():
        if not isinstance(fragment, dict) or set(fragment) not in (
                {"revision", "value"}, {"revision", "value", "ordinal"}):
            raise ValueError("Structured fragment record is invalid")
        row = validate_proposal({**fragment["value"], "expectedRevision": None}, binding["sourceLines"])
        if row["id"] != ident or revision(row) != fragment["revision"] \
                or serialized(row) != serialized(fragment["value"]):
            raise ValueError("Structured fragment revision is invalid")
    legacy = not any("ordinal" in fragment for fragment in fragments.values())
    if legacy:
        items = progress.get("items")
        ids = [item.get("id") for item in items] if isinstance(items, list) and all(isinstance(item, dict) for item in items) else []
        if len(ids) != len(fragments) or len(set(ids)) != len(ids) or set(ids) != set(fragments):
            raise ValueError("Legacy structured ledger order is invalid")
        for ordinal, ident in enumerate(ids):
            fragments[ident]["ordinal"] = ordinal
    elif any(type(fragment.get("ordinal")) is not int for fragment in fragments.values()) \
            or sorted(fragment["ordinal"] for fragment in fragments.values()) != list(range(len(fragments))):
        raise ValueError("Structured fragment ordinals are invalid")
    expected = assemble(binding, fragments, complete=progress.get("complete") is True)
    original = copy.deepcopy(value)
    if legacy:
        for ident, fragment in original["authoring_progress"]["fragments"].items():
            fragment["ordinal"] = fragments[ident]["ordinal"]
    if serialized(original) != serialized(expected):
        raise ValueError("Structured export differs from its fragments")
    return expected


def propose(binding, spec, args):
    row = validate_proposal(args, binding["sourceLines"])
    fragments = copy.deepcopy(spec["authoring_progress"]["fragments"])
    old = fragments.get(row["id"])
    if args["expectedRevision"] != (old["revision"] if old else None):
        raise ValueError("Requirement revision conflict; read the current checkpoint")
    digest = revision(row)
    fragments[row["id"]] = {"revision": digest, "value": row,
                            "ordinal": old["ordinal"] if old else len(fragments)}
    return assemble(binding, fragments), digest


def finish(binding, spec, args):
    if args != {}:
        raise ValueError("finish_authoring accepts no fields")
    fragments = spec["authoring_progress"]["fragments"]
    covered = set()
    for fragment in fragments.values():
        start, end = fragment["value"]["source_lines"]
        covered.update(range(start, end + 1))
    missing = set(range(1, binding["sourceLines"] + 1)) - covered
    if missing:
        raise ValueError("Source coverage incomplete; first missing line " + str(min(missing)))
    visited, active = set(), set()

    def visit(ident):
        if ident not in fragments:
            raise ValueError("Unknown requirement dependency: " + ident)
        if ident in active:
            raise ValueError("Cyclic requirement dependency: " + ident)
        if ident in visited:
            return
        active.add(ident)
        for dep in fragments[ident]["value"]["depends_on"]:
            visit(dep)
        active.remove(ident)
        visited.add(ident)
    for ident in fragments:
        visit(ident)
    return assemble(binding, fragments, complete=True)


PROPOSAL_SCHEMA = {
    "name": "propose_requirement",
    "description": "Propose or replace one source-bound requirement. Use expectedRevision null for a new id, or its current revision for replacement. Other requirements are preserved. No approval is granted.",
    "parameters": {
        "type": "object", "additionalProperties": False,
        "required": ["id", "expectedRevision", "source_lines", "text", "kind"],
        "properties": {
            "id": {"type": "string"}, "expectedRevision": {"type": ["string", "null"]},
            "source_lines": {"type": "array", "items": {"type": "integer"}, "minItems": 2, "maxItems": 2},
            "text": {"type": "string"}, "kind": {"type": "string", "enum": ["context", "requirement"]},
            "disposition": {"type": "string", "enum": sorted(DISPOSITIONS)}, "reason": {"type": "string"},
            "depends_on": {"type": "array", "items": {"type": "string"}},
            "setup": {"type": "object"},
            **{name: {"type": "array", "items": {"type": "object"} if name in ("workflows", "askai_reserve") else {"type": "string"}}
               for name in ARRAYS}
        }
    }
}
FINISH_SCHEMA = {
    "name": "finish_authoring", "description": "Finish source accounting only after every source line is covered and dependencies resolve. This does not approve or implement the spec.",
    "parameters": {"type": "object", "properties": {}, "additionalProperties": False}
}


if __name__ == "__main__":
    # Il runner chiede se il writer riprenderebbe lo spec su disco: lo stesso load_spec, senza scrivere.
    import sys
    try:
        load_spec(binding_value(json.loads(sys.argv[1])), json.load(sys.stdin))
    except Exception as error:
        print(error)
        sys.exit(1)
