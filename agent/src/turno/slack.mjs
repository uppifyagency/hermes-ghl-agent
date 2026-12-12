// The review notifier the worker uses for a delivery. The kind (slack, webhook, stdout) and its
// destination come from config (notify.review); see src/adapters/notify.mjs.
import { config } from '../config.mjs';
import { reviewNotifier } from '../adapters/notify.mjs';

/** The configured review notifier. `options.config` and `options.fetchImpl` are for tests. */
export function clientSlack(options = {}) {
  return reviewNotifier(options.config ?? config(), options);
}
