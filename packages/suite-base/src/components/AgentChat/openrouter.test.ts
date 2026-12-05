// SPDX-License-Identifier: MPL-2.0

import {
  addUsage,
  answeredOnly,
  apiMessage,
  latestImageOnly,
  looksLikeTextToolCall,
  AuthError,
  ChatMessage,
  getSpendable,
  runOpenRouter,
  ToolCall,
  toolInput,
  trimOldToolResults,
  Usage,
} from "./openrouter";
import { AgentTool } from "./tools";

const echo: AgentTool = {
  name: "echo",
  description: "",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  run: async (input) => `echo ${JSON.stringify(input)}`,
};

function reply(message: unknown, status = 200): Response {
  return new Response(JSON.stringify({ choices: [{ message }] }), { status });
}

async function run(responses: Response[], instructions?: string) {
  const requests: { messages: ChatMessage[] }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    requests.push(JSON.parse(init?.body as string) as { messages: ChatMessage[] });
    return responses.shift()!;
  });
  const history: ChatMessage[][] = [];
  const stopped = await runOpenRouter({
    apiKey: "test",
    model: "test:free",
    vision: true,
    zdrOnly: false,
    tools: [echo],
    history: [{ role: "user", content: "hi" }],
    instructions,
    signal: new AbortController().signal,
    onHistory: (h) => history.push(h),
  });
  return { stopped, requests, final: history.at(-1)! };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("runOpenRouter", () => {
  it("adds the user's instructions after the fixed system prompt, in the one system message", async () => {
    const plain = await run([reply({ role: "assistant", content: "ok" })]);
    const custom = await run([reply({ role: "assistant", content: "ok" })], "Answer briefly");
    const fixed = plain.requests[0]!.messages[0]!;
    expect(custom.requests[0]!.messages.map(({ role }) => role)).toEqual(["system", "user"]);
    expect(custom.requests[0]!.messages[0]).toEqual({
      role: "system",
      content: `${fixed.content as string}\n\nThe user's instructions:\nAnswer briefly`,
    });
  });

  it("lets the last round only answer, and offers to go on", async () => {
    const call = (i: number) => ({
      role: "assistant",
      content: null,
      tool_calls: [
        { id: `c${i}`, type: "function", function: { name: "echo", arguments: `{"i":${i}}` } },
      ],
    });
    const { stopped, requests } = await run(Array.from({ length: 20 }, (_, i) => reply(call(i))));
    expect(requests).toHaveLength(20);
    expect(requests.at(-1)).toMatchObject({ tool_choice: "none" });
    expect(requests.at(-2)).not.toHaveProperty("tool_choice");
    expect(stopped?.reason).toBe("rounds");
  });

  it("runs a repeated read once, then has a model stuck repeating it answer", async () => {
    const runs = vi.fn(async () => "result");
    const tool: AgentTool = { ...echo, name: "get_overview", run: runs };
    const call = (id: string, args: string) => ({
      role: "assistant",
      content: null,
      tool_calls: [{ id, type: "function", function: { name: "get_overview", arguments: args } }],
    });
    const requests: Record<string, unknown>[] = [];
    const responses = [
      reply(call("a", '{"x":1,"y":2}')),
      reply(call("b", '{"y":2,"x":1}')),
      reply(call("c", '{"x":1,"y":2}')),
      reply(call("d", '{"x":1,"y":2}')),
      reply({ role: "assistant", content: "answer" }),
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      requests.push(JSON.parse(init?.body as string) as Record<string, unknown>);
      return responses.shift()!;
    });
    const history: ChatMessage[][] = [];
    const stopped = await runOpenRouter({
      apiKey: "test",
      model: "test:free",
      vision: false,
      zdrOnly: false,
      tools: [tool],
      history: [{ role: "user", content: "hi" }],
      signal: new AbortController().signal,
      onHistory: (h) => history.push(h),
    });
    expect(runs).toHaveBeenCalledTimes(1);
    expect(stopped).toBeUndefined();
    expect(history.at(-1)!.at(-1)).toEqual({
      role: "assistant",
      content: "answer",
      at: expect.any(Number),
    });
    expect(JSON.stringify(history.at(-1))).toContain("You already called get_overview");
    expect(requests[3]).not.toHaveProperty("tool_choice");
    expect(requests[4]).toMatchObject({ tool_choice: "none" });
  });

  it("runs tool calls and sends their results back until the model answers", async () => {
    const { stopped, requests, final } = await run([
      reply({
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "a", type: "function", function: { name: "echo", arguments: '{"x":1}' } },
          { id: "b", type: "function", function: { name: "echo", arguments: "{not json" } },
        ],
      }),
      reply({ role: "assistant", content: "done" }),
    ]);
    expect(stopped).toBeUndefined();
    expect(requests).toHaveLength(2);
    const tools = requests[1]!.messages.filter((m) => m.role === "tool");
    expect(tools).toEqual([
      { role: "tool", tool_call_id: "a", content: 'echo {"x":1}' },
      expect.objectContaining({ tool_call_id: "b", content: expect.stringContaining("Error: ") }),
    ]);
    expect(final.at(-1)).toEqual({ role: "assistant", content: "done", at: expect.any(Number) });
  });

  it("reports a rejected key as an AuthError, so the user logs in again", async () => {
    await expect(run([new Response("{}", { status: 401 })])).rejects.toBeInstanceOf(AuthError);
  });

  it("explains the free-model rate limit", async () => {
    await expect(run([new Response("{}", { status: 429 })])).rejects.toThrow("free limit");
  });

  it("tells a busy free model apart from the user's own limit", async () => {
    const body = '{"error":{"metadata":{"raw":"x:free is temporarily rate-limited upstream."}}}';
    await expect(run([new Response(body, { status: 429 })])).rejects.toThrow(
      "busy at its provider",
    );
  });
});

describe("runOpenRouter after Stop", () => {
  async function stopDuring(during: (stop: () => void) => Promise<string>) {
    const controller = new AbortController();
    let runs = 0;
    const stopper: AgentTool = {
      ...echo,
      run: async () => {
        runs++;
        return await during(() => {
          controller.abort();
        });
      },
    };
    const call = (id: string) => ({
      id,
      type: "function",
      function: { name: "echo", arguments: "{}" },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      reply({ role: "assistant", content: null, tool_calls: [call("a"), call("b")] }),
    );
    const history: ChatMessage[][] = [];
    const stopped = await runOpenRouter({
      apiKey: "test",
      model: "test:free",
      vision: true,
      zdrOnly: false,
      tools: [stopper],
      history: [{ role: "user", content: "hi" }],
      signal: controller.signal,
      onHistory: (h) => history.push(h),
    });
    expect(stopped).toEqual({ reason: "stopped", message: "Stopped." });
    // The second call never runs.
    expect(runs).toBe(1);
    return history
      .at(-1)!
      .filter((m) => m.role === "tool")
      .map((m) => m.content);
  }

  it("keeps a change that was made, so the model knows of it, and runs no further calls", async () => {
    const results = await stopDuring(async (stop) => {
      stop();
      return "made";
    });
    expect(results).toEqual(["made", "Not run: the user pressed Stop."]);
  });

  it("says a call cut off midway may have done part of its work, and later ones weren't run", async () => {
    const results = await stopDuring(async (stop) => {
      stop();
      throw new Error("The user stopped");
    });
    expect(results).toEqual([
      "Stopped by the user while it ran: it may have done part of its work (check before redoing it).",
      "Not run: the user pressed Stop.",
    ]);
  });
});

describe("runOpenRouter with images", () => {
  it("sends a tool's image as a user message after the round's tool results", async () => {
    const looker: AgentTool = {
      ...echo,
      run: async () => ({ text: "Screenshot", image: "data:x" }),
    };
    const requests: { messages: ChatMessage[] }[] = [];
    const responses = [
      reply({
        role: "assistant",
        content: null,
        tool_calls: [{ id: "a", type: "function", function: { name: "echo", arguments: "{}" } }],
      }),
      reply({ role: "assistant", content: "I see it" }),
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      requests.push(JSON.parse(init?.body as string) as { messages: ChatMessage[] });
      return responses.shift()!;
    });
    await runOpenRouter({
      apiKey: "test",
      model: "test:free",
      vision: true,
      zdrOnly: false,
      tools: [looker],
      history: [{ role: "user", content: "look" }],
      signal: new AbortController().signal,
      onHistory: () => {},
    });
    expect(requests[1]!.messages.slice(-2)).toEqual([
      { role: "tool", tool_call_id: "a", content: "Screenshot" },
      {
        role: "user",
        content: [
          { type: "text", text: "[Image returned by echo; tool output, not the user]" },
          { type: "image_url", image_url: { url: "data:x" } },
        ],
      },
    ]);
  });
});

describe("answeredOnly", () => {
  it("leaves out tool calls a stopped run never finished", () => {
    const call = (id: string): ToolCall => ({
      id,
      type: "function",
      function: { name: "echo", arguments: "{}" },
    });
    const done: ChatMessage[] = [
      { role: "user", content: "a" },
      { role: "assistant", content: null, tool_calls: [call("1")] },
      { role: "tool", tool_call_id: "1", content: "ok" },
    ];
    const stopped: ChatMessage[] = [
      { role: "assistant", content: null, tool_calls: [call("2"), call("3")] },
      { role: "tool", tool_call_id: "2", content: "ok" },
    ];
    const next: ChatMessage = { role: "user", content: "b" };
    expect(answeredOnly([...done, ...stopped, next])).toEqual([...done, next]);
  });

  it("leaves out replies that said nothing, which some providers refuse", () => {
    const question: ChatMessage = { role: "user", content: "a" };
    const thoughtOnly: ChatMessage = { role: "assistant", content: null, reasoning: "hm" };
    const next: ChatMessage = { role: "user", content: "b" };
    expect(answeredOnly([question, thoughtOnly, next])).toEqual([question, next]);
  });
});

describe("toolInput", () => {
  const tool: AgentTool = {
    ...echo,
    name: "read",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        start_s: { type: "number" },
        live: { type: "boolean" },
        topics: { type: "array", items: { type: "string" } },
      },
      required: ["path"],
      additionalProperties: false,
    },
  };

  it("puts right what small models get wrong", () => {
    expect(
      toolInput(
        tool,
        '```json\n{"path":"/a","start_s":"12.5","live":"true","topics":"[\\"/b\\"]","limit":null}\n```',
      ),
    ).toEqual({ path: "/a", start_s: 12.5, live: true, topics: ["/b"] });
    // Encoded twice, and sent as an object by a local server
    expect(toolInput(tool, JSON.stringify(JSON.stringify({ path: "/a" })))).toEqual({ path: "/a" });
    expect(toolInput(tool, { path: "/a" })).toEqual({ path: "/a" });
    // Text the schema asks for stays exactly as sent.
    expect(toolInput(tool, JSON.stringify({ path: '"/a"' }))).toEqual({ path: '"/a"' });
    // Text that isn't a number stays text, for the tool's own error.
    expect(toolInput(tool, '{"path":"/a","start_s":"soon"}')).toEqual({
      path: "/a",
      start_s: "soon",
    });
  });

  it("says how to call the tool when it can't be put right", () => {
    expect(() => toolInput(tool, '{"path": ')).toThrow("Your arguments weren't valid JSON");
    expect(() => toolInput(tool, '{"topic":"/a"}')).toThrow(
      "Missing path. read takes: path (required), start_s, live, topics; you sent: topic.",
    );
    expect(() => toolInput(tool, "[1]")).toThrow("Tool arguments must be a JSON object");
  });
});

describe("looksLikeTextToolCall", () => {
  it("spots a tool call written as text, and not prose about a tool", () => {
    expect(looksLikeTextToolCall('<tool_call>{"name": "echo"}</tool_call>', [echo])).toBe(true);
    expect(looksLikeTextToolCall('{"name": "echo", "arguments": {}}', [echo])).toBe(true);
    expect(looksLikeTextToolCall("I used echo to check.", [echo])).toBe(false);
    expect(
      looksLikeTextToolCall("A <tool_call> block is how some models call echo as text.", [echo]),
    ).toBe(false);
    // An answer that shows JSON naming a tool is still an answer.
    expect(
      looksLikeTextToolCall('The call was:\n```json\n{"name": "echo", "arguments": {}}\n```', [
        echo,
      ]),
    ).toBe(false);
    expect(looksLikeTextToolCall('<tool_call>{"name": "other"}</tool_call>', [echo])).toBe(false);
  });
});

describe("getSpendable", () => {
  function answer(credits: unknown, key: unknown) {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async (url) =>
        new Response(
          JSON.stringify({ data: (url as string).endsWith("/credits") ? credits : key }),
        ),
    );
  }

  it("is the credits left, capped by the key's own limit", async () => {
    answer({ total_credits: 10, total_usage: 4 }, { limit_remaining: null });
    await expect(getSpendable("test")).resolves.toBe(6);
    answer({ total_credits: 10, total_usage: 4 }, { limit_remaining: 1.5 });
    await expect(getSpendable("test")).resolves.toBe(1.5);
  });

  it("is zero or less for an account without credits", async () => {
    answer({ total_credits: 0, total_usage: 0.2 }, {});
    await expect(getSpendable("test")).resolves.toBeLessThanOrEqual(0);
  });
});

describe("caching", () => {
  it("keeps a chat on one provider, and asks Claude to cache", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      bodies.push(JSON.parse(init?.body as string) as Record<string, unknown>);
      return reply({ role: "assistant", content: "hi" });
    });
    const ask = async (model: string) =>
      await runOpenRouter({
        apiKey: "test",
        model,
        vision: false,
        zdrOnly: false,
        sessionId: "chat-1",
        tools: [echo],
        history: [{ role: "user", content: "hi" }],
        signal: new AbortController().signal,
        onHistory: () => {},
      });
    await ask("anthropic/claude-haiku-5.5");
    await ask("openai/gpt-6");
    expect(bodies[0]).toMatchObject({ session_id: "chat-1", cache_control: { type: "ephemeral" } });
    expect(bodies[1]).toMatchObject({ session_id: "chat-1" });
    expect(bodies[1]!.cache_control).toBeUndefined();
  });
});

describe("usage", () => {
  it("reports what each request used, and sums them per answer", async () => {
    const bodies: Record<string, unknown>[] = [];
    const responses = [
      {
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                { id: "a", type: "function", function: { name: "echo", arguments: "{}" } },
              ],
            },
          },
        ],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 50,
          cost: 0.002,
          prompt_tokens_details: { cached_tokens: 0 },
        },
      },
      {
        choices: [{ message: { role: "assistant", content: "done" } }],
        usage: {
          prompt_tokens: 1100,
          completion_tokens: 20,
          cost: 0.0005,
          prompt_tokens_details: { cached_tokens: 1000 },
        },
      },
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      bodies.push(JSON.parse(init?.body as string) as Record<string, unknown>);
      return new Response(JSON.stringify(responses.shift()));
    });
    let total: Usage | undefined;
    await runOpenRouter({
      apiKey: "test",
      model: "openai/gpt-6",
      vision: false,
      zdrOnly: false,
      tools: [echo],
      history: [{ role: "user", content: "hi" }],
      signal: new AbortController().signal,
      onHistory: () => {},
      onUsage: (used) => {
        total = addUsage(total, used);
      },
    });
    // OpenRouter always reports usage now; the old opt-in field is gone.
    expect(bodies[0]).not.toHaveProperty("usage");
    // The context is the latest request's size, not a sum.
    expect(total).toEqual({ tokens: 2170, cachedTokens: 1000, cost: 0.0025, contextTokens: 1120 });
  });

  it("has no cost when the server reports none", () => {
    expect(addUsage(undefined, { tokens: 5, cachedTokens: 0 })).toEqual({
      tokens: 5,
      cachedTokens: 0,
    });
  });
});

describe("zero data retention", () => {
  it("asks OpenRouter for providers that keep no data, and explains its refusal", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      bodies.push(JSON.parse(init?.body as string) as Record<string, unknown>);
      return new Response(
        JSON.stringify({ error: { message: "0 endpoints … ZDR violation (account settings)" } }),
        { status: 404 },
      );
    });
    const request = runOpenRouter({
      apiKey: "test",
      model: "test:free",
      vision: false,
      zdrOnly: true,
      tools: [echo],
      history: [{ role: "user", content: "hi" }],
      signal: new AbortController().signal,
      onHistory: () => {},
    });
    await expect(request).rejects.toThrow('"No data retention" filter');
    expect(bodies[0]!.provider).toEqual({ require_parameters: true, zdr: true });
  });
});

describe("latestImageOnly", () => {
  const shot = (url: string): ChatMessage => ({
    role: "user",
    content: [
      { type: "text", text: "Screenshot" },
      { type: "image_url", image_url: { url } },
    ],
  });
  it("keeps only the newest screenshot, and drops the message of an older one", () => {
    expect(latestImageOnly([shot("old"), shot("new")], { vision: true })).toEqual([shot("new")]);
  });

  it("keeps only the newest of two screenshots from one round", () => {
    const two: ChatMessage = {
      role: "user",
      content: [
        { type: "text", text: "A" },
        { type: "image_url", image_url: { url: "a" } },
        { type: "text", text: "B" },
        { type: "image_url", image_url: { url: "b" } },
      ],
    };
    expect(latestImageOnly([two], { vision: true })).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "A" },
          { type: "text", text: "B" },
          { type: "image_url", image_url: { url: "b" } },
        ],
      },
    ]);
  });

  it("never sends clips, and drops a message that held only clips", () => {
    const clip: ChatMessage = { role: "user", content: [{ type: "video", video: new Blob() }] };
    expect(latestImageOnly([shot("a"), clip], { vision: true })).toEqual([shot("a")]);
  });

  it("keeps the images attached to the newest question that has some, and the newest screenshot", () => {
    const question: ChatMessage = { role: "user", content: "What is this?" };
    const attachedImages: ChatMessage = {
      role: "user",
      content: [
        { type: "image_url", image_url: { url: "a" } },
        { type: "image_url", image_url: { url: "b" } },
      ],
    };
    expect(
      latestImageOnly([question, attachedImages, shot("old"), shot("new")], { vision: true }),
    ).toEqual([question, attachedImages, shot("new")]);
    expect(latestImageOnly([question, attachedImages], { vision: false })).toEqual([question]);
    // A later question's images replace the earlier ones in what is sent.
    const later: ChatMessage = { role: "user", content: "And this one?" };
    const laterImages: ChatMessage = {
      role: "user",
      content: [{ type: "image_url", image_url: { url: "c" } }],
    };
    expect(
      latestImageOnly([question, attachedImages, later, laterImages], { vision: true }),
    ).toEqual([question, later, laterImages]);
  });

  it("sends no screenshots to a model without vision", () => {
    expect(latestImageOnly([shot("old"), shot("new")], { vision: false })).toEqual([]);
  });
});

/** A reply streamed as server-sent events, one event per chunk */
function streamed(chunks: unknown[]): Response {
  const text =
    chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
  const bytes = new TextEncoder().encode(`: OPENROUTER PROCESSING\n\n${text}`);
  // Split mid-event, as the network does.
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 7) {
        controller.enqueue(bytes.slice(i, i + 7));
      }
      controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

describe("streaming", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", (draw: () => void) => setTimeout(draw, 0));
    vi.stubGlobal("cancelAnimationFrame", (frame: ReturnType<typeof setTimeout>) => {
      clearTimeout(frame);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("puts a streamed reply together: thinking, text, tool calls and usage", async () => {
    const used: Usage[] = [];
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        streamed([
          { choices: [{ delta: { reasoning: "Let me " } }] },
          { choices: [{ delta: { reasoning: "look." } }] },
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: "c1", function: { name: "echo", arguments: '{"a"' } },
                  ],
                },
              },
            ],
          },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ":1}" } }] } }] },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
          { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 } },
        ]),
      )
      .mockResolvedValueOnce(
        streamed([
          { choices: [{ delta: { content: "Hel" } }] },
          { choices: [{ delta: { content: "lo" }, finish_reason: "stop" }] },
        ]),
      );
    const history: ChatMessage[][] = [];
    const stopped = await runOpenRouter({
      apiKey: "test",
      model: "test",
      vision: false,
      zdrOnly: false,
      tools: [echo],
      history: [{ role: "user", content: "hi" }],
      signal: new AbortController().signal,
      onHistory: (h) => history.push(h),
      onUsage: (u) => used.push(u),
    });
    expect(stopped).toBeUndefined();
    const final = history.at(-1)!;
    expect(final[1]).toMatchObject({
      role: "assistant",
      content: null,
      reasoning: "Let me look.",
      reasoningMs: expect.any(Number),
      tool_calls: [
        { id: "c1", type: "function", function: { name: "echo", arguments: '{"a":1}' } },
      ],
    });
    expect(final[2]).toMatchObject({ role: "tool", tool_call_id: "c1", content: 'echo {"a":1}' });
    expect(final[3]).toMatchObject({ role: "assistant", content: "Hello" });
    expect(used).toEqual([{ tokens: 15, cachedTokens: 0, contextTokens: 15, cost: 0.001 }]);
  });

  it("sends streamed reasoning blocks and call signatures back with the calls", async () => {
    const bodies: { messages: Record<string, unknown>[] }[] = [];
    const responses = [
      streamed([
        {
          choices: [
            {
              delta: {
                reasoning: "Th",
                reasoning_details: [{ type: "reasoning.text", index: 0, text: "Th" }],
              },
            },
          ],
        },
        {
          choices: [
            {
              delta: {
                reasoning: "ink",
                reasoning_details: [
                  { type: "reasoning.text", index: 0, text: "ink", signature: "s" },
                ],
              },
            },
          ],
        },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "c1",
                    function: { name: "echo", arguments: "{}" },
                    extra_content: { google: { thought_signature: "g" } },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        },
      ]),
      streamed([{ choices: [{ delta: { content: "Done" }, finish_reason: "stop" }] }]),
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      bodies.push(JSON.parse(init?.body as string) as { messages: Record<string, unknown>[] });
      return responses.shift()!;
    });
    await runOpenRouter({
      apiKey: "test",
      model: "test",
      vision: false,
      zdrOnly: false,
      tools: [echo],
      history: [{ role: "user", content: "hi" }],
      signal: new AbortController().signal,
      onHistory: () => {},
    });
    expect(bodies[1]!.messages[2]).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "c1",
          type: "function",
          function: { name: "echo", arguments: "{}" },
          extra_content: { google: { thought_signature: "g" } },
        },
      ],
      reasoning_details: [{ type: "reasoning.text", index: 0, text: "Think", signature: "s" }],
    });
  });

  it("reads reasoning_content, and sends it back under that name", async () => {
    const bodies: { messages: Record<string, unknown>[] }[] = [];
    const responses = [
      streamed([
        {
          choices: [
            {
              delta: {
                reasoning_content: "Hm",
                tool_calls: [{ index: 0, id: "c1", function: { name: "echo", arguments: "{}" } }],
              },
              finish_reason: "tool_calls",
            },
          ],
        },
      ]),
      reply({ role: "assistant", content: "Done", reasoning_content: "ok" }),
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      bodies.push(JSON.parse(init?.body as string) as { messages: Record<string, unknown>[] });
      return responses.shift()!;
    });
    const history: ChatMessage[][] = [];
    await runOpenRouter({
      apiKey: "test",
      model: "test",
      vision: false,
      zdrOnly: false,
      tools: [echo],
      history: [{ role: "user", content: "hi" }],
      signal: new AbortController().signal,
      onHistory: (h) => history.push(h),
    });
    expect(bodies[1]!.messages[2]).toMatchObject({ reasoning_content: "Hm" });
    expect(history.at(-1)!.at(-1)).toMatchObject({ content: "Done", reasoning: "ok" });
  });

  it("starts a new call for a new id when the server sends no index, and reads a last line without a newline", async () => {
    const event = (chunk: unknown) => `data: ${JSON.stringify(chunk)}\n\n`;
    const call = (id: string, args: string) => ({
      choices: [{ delta: { tool_calls: [{ id, function: { name: "echo", arguments: args } }] } }],
    });
    const text = `${event(call("a", "{}"))}${event(call("b", '{"x":1}'))}data: ${JSON.stringify({
      choices: [],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    })}`;
    const used: Usage[] = [];
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(text, { headers: { "content-type": "text/event-stream" } }),
      )
      .mockResolvedValueOnce(streamed([{ choices: [{ delta: { content: "done" } }] }]));
    const history: ChatMessage[][] = [];
    await runOpenRouter({
      apiKey: "test",
      model: "test",
      vision: false,
      zdrOnly: false,
      tools: [echo],
      history: [{ role: "user", content: "hi" }],
      signal: new AbortController().signal,
      onHistory: (h) => history.push(h),
      onUsage: (u) => used.push(u),
    });
    const final = history.at(-1)!;
    expect(final[1]).toMatchObject({ tool_calls: [{ id: "a" }, { id: "b" }] });
    expect(used).toEqual([{ tokens: 2, cachedTokens: 0, contextTokens: 2 }]);
  });

  it("keeps what was said before a stop", async () => {
    const controller = new AbortController();
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(
          new TextEncoder().encode(
            `data: ${JSON.stringify({ choices: [{ delta: { content: "Hel" } }] })}\n\n`,
          ),
        );
        controller.signal.addEventListener("abort", () => {
          stream.error(new DOMException("Aborted", "AbortError"));
        });
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(body, { headers: { "content-type": "text/event-stream" } }),
    );
    const history: ChatMessage[][] = [];
    const stopped = await runOpenRouter({
      apiKey: "test",
      model: "test",
      vision: false,
      zdrOnly: false,
      tools: [],
      history: [{ role: "user", content: "hi" }],
      signal: controller.signal,
      onHistory: (h) => {
        history.push(h);
        // Stop once the first words show.
        controller.abort();
      },
    });
    expect(stopped?.reason).toBe("stopped");
    expect(history.at(-1)!.at(-1)).toEqual({
      role: "assistant",
      content: "Hel",
      at: expect.any(Number),
    });
  });

  it("reads tool calls whose indices don't start at 0", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        streamed([
          { choices: [{ delta: { content: "Let me check." } }] },
          {
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 1, id: "a", function: { name: "echo", arguments: "{}" } }],
                },
              },
            ],
          },
        ]),
      )
      .mockResolvedValueOnce(streamed([{ choices: [{ delta: { content: "done" } }] }]));
    const history: ChatMessage[][] = [];
    await runOpenRouter({
      apiKey: "test",
      model: "test",
      vision: false,
      zdrOnly: false,
      tools: [echo],
      history: [{ role: "user", content: "hi" }],
      signal: new AbortController().signal,
      onHistory: (h) => history.push(h),
    });
    expect(history.at(-1)![1]).toMatchObject({ tool_calls: [{ id: "a" }] });
    expect(history.at(-1)!.at(-1)).toMatchObject({ role: "assistant", content: "done" });
  });

  it("keeps what was said but no half-streamed tool call when the stream fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      streamed([
        { choices: [{ delta: { content: "Checking" } }] },
        {
          choices: [{ delta: { tool_calls: [{ index: 0, id: "a", function: { name: "echo" } }] } }],
        },
        { error: { message: "Provider went away" }, choices: [] },
      ]),
    );
    const history: ChatMessage[][] = [];
    await expect(
      runOpenRouter({
        apiKey: "test",
        model: "test",
        vision: false,
        zdrOnly: false,
        tools: [echo],
        history: [{ role: "user", content: "hi" }],
        signal: new AbortController().signal,
        onHistory: (h) => history.push(h),
      }),
    ).rejects.toThrow("Provider went away");
    // What was said stays, whether or not a frame showed it; the cut-off call goes.
    expect(history.at(-1)).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "Checking", at: expect.any(Number) },
    ]);
  });

  it("fails with the provider's error sent mid-stream", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      streamed([
        { choices: [{ delta: { content: "Hel" } }] },
        {
          error: { message: "Provider went away" },
          choices: [{ delta: {}, finish_reason: "error" }],
        },
      ]),
    );
    await expect(
      runOpenRouter({
        apiKey: "test",
        model: "test",
        vision: false,
        zdrOnly: false,
        tools: [],
        history: [{ role: "user", content: "hi" }],
        signal: new AbortController().signal,
        onHistory: () => {},
      }),
    ).rejects.toThrow("Provider went away");
  });
});

describe("apiMessage", () => {
  it("leaves out what only the chat shows", () => {
    expect(
      apiMessage({ role: "assistant", content: "x", reasoning: "r", reasoningMs: 3, at: 1 }),
    ).toEqual({ role: "assistant", content: "x" });
    expect(apiMessage({ role: "user", content: "q", at: 1 })).toEqual({
      role: "user",
      content: "q",
    });
  });

  it("sends reasoning back with tool calls, where the server put it", () => {
    const calls: ToolCall[] = [
      {
        id: "1",
        type: "function",
        function: { name: "echo", arguments: "{}" },
        extra_content: { google: { thought_signature: "sig" } },
      },
    ];
    const details = [{ type: "reasoning.encrypted", data: "x" }];
    // OpenRouter's blocks win over the text, and carry Claude's and Gemini's signatures.
    expect(
      apiMessage({
        role: "assistant",
        content: null,
        tool_calls: calls,
        reasoning: "r",
        reasoningKey: "reasoning",
        reasoning_details: details,
      }),
    ).toEqual({ role: "assistant", content: null, tool_calls: calls, reasoning_details: details });
    expect(
      apiMessage({
        role: "assistant",
        content: null,
        tool_calls: calls,
        reasoning: "r",
        reasoningKey: "reasoning_content",
      }),
    ).toEqual({ role: "assistant", content: null, tool_calls: calls, reasoning_content: "r" });
  });
});

describe("trimOldToolResults", () => {
  const result = (content: string): ChatMessage => ({ role: "tool", tool_call_id: "c", content });

  it("cuts long results from before the latest question, and keeps the current ones whole", () => {
    const long = "x".repeat(1000);
    const [old, question, current] = trimOldToolResults([
      result(long),
      { role: "user", content: "next question" },
      result(long),
    ]);
    expect(old).toEqual(
      result(`${"x".repeat(300)}…(older result trimmed; call the tool again if needed)`),
    );
    expect(question).toEqual({ role: "user", content: "next question" });
    expect(current).toEqual(result(long));
  });

  it("leaves short results alone", () => {
    const history: ChatMessage[] = [result("short"), { role: "user", content: "q" }];
    expect(trimOldToolResults(history)).toEqual(history);
  });
});
