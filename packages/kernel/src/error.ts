const messages = {
  metrics_unavailable: 'The host has not configured the metrics service for this workspace.',
  build_unavailable: 'The host has not enabled this test pipeline and source.',
  ai_disabled:
    'No model is configured for this agent. Ask the host to configure it, or run the operation directly.',
  conversation_closed: 'Access, tools or the model have changed. Start a new conversation.',
  turn_slots:
    'Two turns are still active. Use dipper conversation list to find a turn to finish or stop.',
  limit_reached:
    'This execution reached its limit. Check recent work and start a new conversation.',
  sign_in: 'Sign in and try again. Use dipper logout to clear an expired local session.',
  effect_limit: 'This operation exceeds the allowed effect. Use a read or a preview instead.',
  snapshot_too_large:
    'This snapshot is too large for chat. Use record.search for a narrower read or run the snapshot directly from the CLI.',
  not_loaded: 'This day is missing from the publication. Use dataset.show to check coverage.',
  no_records: 'The dataset has no saved records to copy or compare.',
  unchanged:
    'The ordinary fields already match. Nothing was saved. Use record.decide to change a decision.',
  record_limit: 'A record, dataset or daily write limit would be exceeded. Nothing was saved.',
  not_unique:
    'Another current record already holds this decision for the same values. Nothing was saved. Search the current records before deciding again.',
  invalid_input: 'Check the input against the operation schema.',
  approval_required: 'The current policy requires an independent approval before publishing.',
  not_configured: 'Configure the server workspace repository before publishing.',
  last_admin: 'Keep an active administrator. Add a replacement before removing this one.',
  forbidden: 'You lack access to this operation or target. Check your groups.',
  conflict:
    'This key already identifies another request. Retry the original input or choose a new key.',
  name_unavailable:
    'Choose new names for the query, app and routine. This operation only creates definitions.',
  stale: 'The request or its source changed. Refresh and review it before trying again.',
  presence_required: 'Review the exact decision and enter your password.',
  presence_failed: 'Fresh proof failed or expired. Review the decision again.',
  blocked: 'A workspace policy blocks this action. Ask an administrator to review it.',
  unavailable: 'The operation could not finish. Check diagnostics using the trace ID.',
  unknown_operation: 'Check the name of the operation.',
}

// A more specific next step for a code that clients already handle.
const guidance = {
  record_decision:
    'This record needs a decision before this action. Review the latest record with record.get. The required person must then make the decision with record.decide.',
}

export class Refusal extends Error {
  readonly code: keyof typeof messages
  constructor(code: keyof typeof messages, next?: keyof typeof guidance) {
    super(next ? guidance[next] : messages[code])
    this.code = code
  }
}

export function requireAccess(allowed: boolean): asserts allowed {
  if (!allowed) throw new Refusal('forbidden')
}
