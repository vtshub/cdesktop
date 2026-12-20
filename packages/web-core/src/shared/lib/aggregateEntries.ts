import type {
  PatchTypeWithKey,
  DisplayEntry,
  AggregatedPatchGroup,
  AggregatedThinkingGroup,
  ToolAggregationType,
} from '@/shared/hooks/useConversationHistory/types';

/**
 * Checks if a patch entry is a user_message entry.
 */
function isUserMessage(entry: PatchTypeWithKey): boolean {
  if (entry.type !== 'NORMALIZED_ENTRY') return false;
  return entry.content.entry_type.type === 'user_message';
}

/**
 * Checks if a patch entry is a thinking entry.
 */
function isThinkingEntry(entry: PatchTypeWithKey): boolean {
  if (entry.type !== 'NORMALIZED_ENTRY') return false;
  return entry.content.entry_type.type === 'thinking';
}

/**
 * Empty thinking entries (no text content) render as a lone icon with no body —
 * common with Claude's signature-only streaming thinking blocks. Hide them.
 */
function isEmptyThinkingEntry(entry: PatchTypeWithKey): boolean {
  if (!isThinkingEntry(entry)) return false;
  if (entry.type !== 'NORMALIZED_ENTRY') return false;
  return entry.content.content.trim() === '';
}

/**
 * Determines if a patch entry can be aggregated and returns its aggregation type.
 * Handles file_read, search, web_fetch, and command_run (categorized by command type).
 */
function getAggregationType(
  entry: PatchTypeWithKey
): ToolAggregationType | null {
  if (entry.type !== 'NORMALIZED_ENTRY') return null;

  const entryType = entry.content.entry_type;
  if (entryType.type !== 'tool_use') return null;

  const { action_type } = entryType;
  if (action_type.action === 'file_read') return 'file_read';
  if (action_type.action === 'search') return 'search';
  if (action_type.action === 'web_fetch') return 'web_fetch';

  if (action_type.action === 'command_run') {
    const category = action_type.category;
    if (
      category === 'read' ||
      category === 'search' ||
      category === 'edit' ||
      category === 'fetch'
    ) {
      return `command_run_${category}`;
    }
  }

  return null;
}

/** Claude Code task-bookkeeping tools: nothing in them is for the reader. */
const NOISE_TOOL_NAMES = new Set([
  'TaskOutput',
  'TaskUpdate',
  'TaskList',
  'TaskGet',
  'TaskStop',
]);

/**
 * Service rows the chat does not show: hook and task lifecycle system lines
 * ("System: hook_started", "System: task_updated") and task-bookkeeping tools.
 * They are dropped before grouping so they do not split a run of actions.
 */
export function isNoiseEntry(entry: PatchTypeWithKey): boolean {
  if (entry.type !== 'NORMALIZED_ENTRY') return false;
  const entryType = entry.content.entry_type;
  if (entryType.type === 'system_message') {
    const text = entry.content.content;
    return (
      typeof text === 'string' &&
      (text.startsWith('System: hook_') || text.startsWith('System: task_'))
    );
  }
  if (entryType.type === 'tool_use') {
    return NOISE_TOOL_NAMES.has(entryType.tool_name);
  }
  return false;
}

/**
 * A tool call that folds into a run of actions. Approvals, questions, plans and
 * subagents stay on their own row: the user has to see or answer them.
 */
function isGroupableTool(entry: PatchTypeWithKey): boolean {
  if (entry.type !== 'NORMALIZED_ENTRY') return false;
  const entryType = entry.content.entry_type;
  if (entryType.type !== 'tool_use') return false;
  if (entryType.status.status === 'pending_approval') return false;
  const action = entryType.action_type.action;
  return (
    action !== 'ask_user_question' &&
    action !== 'plan_presentation' &&
    action !== 'task_create'
  );
}

/**
 * First pass: group consecutive thinking entries within each turn (between user messages)
 * for all turns except the last one.
 */
function aggregateThinkingInPreviousTurns(
  entries: PatchTypeWithKey[]
): PatchTypeWithKey[] {
  if (entries.length === 0) return [];

  // Find all user message indices
  const userMessageIndices: number[] = [];
  entries.forEach((entry, index) => {
    if (isUserMessage(entry)) {
      userMessageIndices.push(index);
    }
  });

  // If there's 0 or 1 user message, no "previous" turns exist
  if (userMessageIndices.length <= 1) {
    return entries;
  }

  // The last user message index marks the start of the "current" turn
  const lastUserMessageIndex =
    userMessageIndices[userMessageIndices.length - 1];

  // Process entries, grouping thinking entries in previous turns
  const result: PatchTypeWithKey[] = [];
  let currentThinkingGroup: PatchTypeWithKey[] = [];

  const flushThinkingGroup = () => {
    if (currentThinkingGroup.length === 0) return;

    if (currentThinkingGroup.length === 1) {
      // Single thinking entry - create a group anyway for consistency in collapsed view
      const entry = currentThinkingGroup[0];
      const aggregatedGroup: AggregatedThinkingGroup = {
        type: 'AGGREGATED_THINKING_GROUP',
        entries: [...currentThinkingGroup],
        patchKey: `agg-thinking:${entry.patchKey}`,
        executionProcessId: entry.executionProcessId,
      };
      // Cast to PatchTypeWithKey to maintain the array type
      result.push(aggregatedGroup as unknown as PatchTypeWithKey);
    } else {
      // Multiple entries - create an aggregated thinking group
      const firstEntry = currentThinkingGroup[0];
      const aggregatedGroup: AggregatedThinkingGroup = {
        type: 'AGGREGATED_THINKING_GROUP',
        entries: [...currentThinkingGroup],
        patchKey: `agg-thinking:${firstEntry.patchKey}`,
        executionProcessId: firstEntry.executionProcessId,
      };
      // Cast to PatchTypeWithKey to maintain the array type
      result.push(aggregatedGroup as unknown as PatchTypeWithKey);
    }

    currentThinkingGroup = [];
  };

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const isInPreviousTurn = i < lastUserMessageIndex;

    // Track turn boundaries
    if (isUserMessage(entry)) {
      // Flush any pending thinking group before the user message
      flushThinkingGroup();
      result.push(entry);
      continue;
    }

    // Only aggregate thinking entries in previous turns
    if (isInPreviousTurn && isThinkingEntry(entry)) {
      currentThinkingGroup.push(entry);
    } else {
      // Flush any pending thinking group
      flushThinkingGroup();
      result.push(entry);
    }
  }

  // Flush any remaining thinking group
  flushThinkingGroup();

  return result;
}

/**
 * Aggregates consecutive entries of the same aggregatable type (file_read, search, web_fetch)
 * into grouped entries for accordion-style display.
 *
 * Also aggregates consecutive file_edit entries for the same file path.
 * Also aggregates thinking entries in previous conversation turns.
 *
 * Rules:
 * - Only group entries of the same type that follow each other consecutively
 * - For file_edit entries, also group by file path
 * - Thinking entries in previous turns (before the last user message) are collapsed
 * - Preserve the original order of entries
 * - Single entries of an aggregatable type are NOT grouped (returned as-is)
 * - At least 2 consecutive entries of the same type are required to form a group
 */
export function aggregateConsecutiveEntries(
  entries: PatchTypeWithKey[]
): DisplayEntry[] {
  if (entries.length === 0) return [];

  const filteredEntries = entries.filter(
    (e) => !isEmptyThinkingEntry(e) && !isNoiseEntry(e)
  );
  if (filteredEntries.length === 0) return [];

  // First pass: aggregate thinking entries in previous turns
  const entriesWithThinkingAggregated =
    aggregateThinkingInPreviousTurns(filteredEntries);

  const result: DisplayEntry[] = [];

  // A run of actions: tool calls with no text between them (thinking lines ride
  // along). Two or more tool calls fold into one row, like the Claude app's
  // "Ran 5 commands"; a lone tool call keeps its own row.
  let run: PatchTypeWithKey[] = [];

  const flushRun = () => {
    if (run.length === 0) return;
    const tools = run.filter(isGroupableTool);
    if (tools.length < 2) {
      result.push(...run);
    } else {
      const kinds = new Set(tools.map((e) => getAggregationType(e)));
      const [only] = [...kinds];
      const aggregationType: ToolAggregationType =
        kinds.size === 1 && only != null ? only : 'mixed';
      const first = run[0];
      const group: AggregatedPatchGroup = {
        type: 'AGGREGATED_GROUP',
        aggregationType,
        entries: [...run],
        patchKey: `agg:${first.patchKey}`,
        executionProcessId: first.executionProcessId,
      };
      result.push(group);
    }
    run = [];
  };

  for (const entry of entriesWithThinkingAggregated) {
    if (
      (entry as unknown as AggregatedThinkingGroup).type ===
      'AGGREGATED_THINKING_GROUP'
    ) {
      flushRun();
      result.push(entry as unknown as DisplayEntry);
      continue;
    }
    if (isGroupableTool(entry)) {
      run.push(entry);
    } else if (isThinkingEntry(entry) && run.length > 0) {
      run.push(entry);
    } else {
      flushRun();
      result.push(entry);
    }
  }
  flushRun();

  return result;
}
