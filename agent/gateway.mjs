// Passes an agent's model requests to OpenAI and adds the key, so the agent never has it.
// Nothing else gets through.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const upstream = process.env.MODEL_UPSTREAM ?? "https://api.openai.com";
const key = readFileSync("/run/secrets/openai_key", "utf8").trim();
if (!key) throw new Error("gateway: the OpenAI key is empty");

const refuse = (response, status, message) =>
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: { message } }));

createServer(async (request, response) => {
  if (request.method !== "POST" || request.url !== "/v1/responses") {
    return refuse(response, 403, "the gateway only passes on model requests");
  }
  const stop = new AbortController();
  response.on("close", () => stop.abort());
  try {
    const answer = await fetch(`${upstream}/v1/responses`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: Readable.toWeb(request),
      duplex: "half",
      redirect: "error",
      signal: stop.signal,
    });
    response.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "application/json" });
    await pipeline(Readable.fromWeb(answer.body), response);
  } catch (error) {
    if (stop.signal.aborted) return;
    console.error("gateway:", error.cause?.message ?? error.message);
    if (response.headersSent) response.destroy();
    else refuse(response, 502, "the gateway could not reach OpenAI");
  }
}).listen(8080);
