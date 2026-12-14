// Pi replays reasoning, messages and calls for store:false, but 1.9 drops the
// hosted clock items. Keep just those items and their positions in the output.
// https://developers.openai.com/api/docs/guides/persistent-reasoning
export type Payload = {
  model?: string;
  input: unknown[];
  reasoning?: { effort?: unknown; experimental?: Record<string, unknown> };
  tools?: { type: string; name?: string }[];
  include?: string[];
  conversation?: unknown;
  truncation?: unknown;
  previous_response_id?: string;
};

type Item = {
  type: string;
  id: string;
  call_id?: string;
  deadline?: string;
  reason?: string;
  current_time?: string;
  output?: string;
};

// Only retain documented timing fields. Never copy arbitrary response data,
// text, reasoning signatures, tool arguments or tool results into custom entries.
function timestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function timingItem(value: unknown): Item | undefined {
  const item = value as Item | null;
  if (!item || typeof item.id !== "string") return;
  const { id, type, deadline, reason, current_time, call_id, output } = item;
  if (
    type === "reasoning_deadline" &&
    timestamp(deadline) &&
    (reason === "activated" || reason === "updated" || reason === "turn_start")
  )
    return { id, type, deadline, reason };
  if (type === "current_time_reminder" && timestamp(current_time)) return { id, type, current_time };
  if (typeof call_id !== "string") return;
  if (type === "clock_call") return { id, type, call_id };
  if (type === "clock_call_output" && timestamp(output)) return { id, type, call_id, output };
}

function anchor(value: unknown) {
  const item = value as Item | null;
  if (item?.type === "message" || item?.type === "reasoning")
    return typeof item.id === "string" ? item.id : undefined;
  if (item?.type === "function_call" || item?.type === "custom_tool_call")
    return typeof item.call_id === "string" ? item.call_id : undefined;
}

type Part = Item | string;

export class HostedClock {
  private before = new Map<string, Item[]>();
  private after = new Map<string, Item[]>();
  private pending: Part[] = [];
  deadline?: Item;

  observe(data: unknown) {
    const event = data as {
      type?: string;
      item?: unknown;
      response?: { output?: unknown[]; incomplete_details?: { reason?: string } };
    } | null;
    if (event?.type === "response.created") this.pending = [];
    if (event?.type === "response.output_item.done") {
      const part = timingItem(event.item) ?? anchor(event.item);
      if (part) this.pending.push(part);
    }
    if (event?.type !== "response.completed" && event?.type !== "response.incomplete") return;
    const output = event.response?.output;
    const parts =
      Array.isArray(output) && output.length
        ? output.map((item) => timingItem(item) ?? anchor(item)).filter((item): item is Part => !!item)
        : this.pending;
    this.pending = [];
    const expired = event.response?.incomplete_details?.reason === "reasoning_deadline_exceeded";
    return { expired, parts: parts.some((part) => typeof part !== "string") ? parts : undefined };
  }

  // Attach each run of timing items to its next replayable item. A trailing
  // run belongs after the last item. An absent anchor means the history was cut.
  remember(parts: unknown[]) {
    let group: Item[] = [];
    let previous: string | undefined;
    for (const part of parts) {
      if (typeof part === "string") {
        if (group.length) this.before.set(part, group);
        previous = part;
        group = [];
      } else {
        const item = timingItem(part);
        if (!item) continue;
        if (item.type === "reasoning_deadline") this.deadline = item;
        group.push(item);
      }
    }
    if (previous && group.length) this.after.set(previous, group);
  }

  request(payload: Payload, items: unknown[]) {
    const seen = new Set(items.map((item) => (item as Item | null)?.id));
    const input: unknown[] = [];
    const insert = (group?: Item[]) => {
      for (const item of group ?? []) {
        if (seen.has(item.id)) continue;
        input.push(item);
        seen.add(item.id);
      }
    };
    for (const item of items) {
      const key = anchor(item);
      if (key) insert(this.before.get(key));
      input.push(item);
      if (key) insert(this.after.get(key));
    }
    // Pi can compact a long tool loop and lose the original deadline's anchor.
    if (this.deadline && !seen.has(this.deadline.id)) input.unshift(this.deadline);
    const { effort: _effort, ...reasoning } = payload.reasoning ?? {};
    const tools = [...(payload.tools ?? [])];
    if (!tools.some((tool) => tool.type === "clock")) tools.push({ type: "clock" });
    return {
      ...payload,
      input,
      tools,
      store: false,
      include: [...new Set([...(payload.include ?? []), "reasoning.encrypted_content"])],
      reasoning: {
        ...reasoning,
        experimental: { ...reasoning.experimental, persistent: { deadline: "24h" } },
      },
    };
  }
}
