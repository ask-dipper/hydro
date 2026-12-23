// Stands in for OpenAI in tests. It speaks just enough of the Responses API.
import { createServer } from "node:http";

createServer(async (request, response) => {
  let raw = "";
  for await (const chunk of request) raw += chunk;
  if (request.headers.authorization !== "Bearer sk-invented") {
    return response.writeHead(401, { "content-type": "application/json" }).end('{"error": {"message": "wrong key"}}');
  }
  const body = JSON.parse(raw);
  if (body.store !== false || !(body.max_output_tokens <= 4096)) return response.writeHead(400).end();
  const outputs = body.input.filter((item) => item.type === "function_call_output").map((item) => JSON.stringify(item.output));
  // Like a real model, it only knows the jobs it was told about.
  const job = /\\n(\w+): remove sold-out products/.exec(raw)?.[1] ?? "unknown";
  const call = (args) => ({ type: "function_call", id: `fc_${outputs.length}`, call_id: `call_${outputs.length}`, name: "run", arguments: JSON.stringify(args), status: "completed" });
  const id = /([a-z2-7]{10}) {2}remove/.exec(outputs[1])?.[1];
  const item = [call({ job, preview: true, changes: [] }), call({ job, preview: false, changes: [] })][outputs.length]
    ?? { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: `Ask the owner to run: dipper approve ${id} --records FOLDER`, annotations: [] }] };
  const events = [
    { type: "response.created", response: { id: "resp_1" } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, ...(item.content ? { content: [] } : { arguments: "" }) } },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { id: "resp_1", status: "completed", output: [item], usage: { input_tokens: 1000, output_tokens: 100, total_tokens: 1100, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } },
  ];
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
}).listen(9000);
