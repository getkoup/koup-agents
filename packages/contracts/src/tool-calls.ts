/** Never guess a client from result order. A missing result ID is safe only
 * when exactly one pending call of that name exists in the current run. */
export function matchingToolCalls<T extends { name: string; toolCallId?: string | null; status?: string }>(
  calls: readonly T[], name: string, id?: string | null,
): T[] {
  return calls.filter(call => call.name === name && (!call.status || call.status === 'running')
    && (!id || call.toolCallId === id));
}
