// A scripted stand-in for a model, with invented prices. It needs no login or network.
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";

const text = (message) => message.content.map((part) => part.text ?? "").join("");

// The next step depends only on the transcript, so it also works after a restart.
function reply({ messages }) {
  const results = messages.filter((message) => message.role === "toolResult").map(text);
  const call = (tool, input) => fauxAssistantMessage([fauxToolCall(tool, input)], { stopReason: "toolUse" });
  switch (results.length) {
    case 0: return call("run", { job: "hide", preview: true });
    case 1: return call("run", { job: "hide", preview: false });
    // It has no such tool. A real model might try anyway.
    case 2: return call("approve", { id: "any" });
  }
  const [, id, product] = /^ {2}(\S+) {2}remove "([^"]*)"/m.exec(results[1]) ?? [];
  return fauxAssistantMessage(id
    ? `${product} is sold out. I proposed removing it from the collection, and nothing has changed yet.\nI can't approve that. The store's owner can: dipper approve ${id} --records FOLDER`
    : `I couldn't propose anything. Dipper said:\n${results[1]}`);
}

export function practiceModel() {
  const faux = fauxProvider({
    provider: "practice",
    models: [{ id: "scripted", cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } }],
  });
  faux.setResponses(Array(50).fill(reply));
  return faux.provider;
}
