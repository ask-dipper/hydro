// OpenAI through the gateway, which is the only thing this container can reach.
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { createProvider } from "@earendil-works/pi-ai/models";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";

export function openaiModel(id) {
  const model = openaiProvider().getModels().find((known) => known.id === id);
  if (!model) throw new Error(`Pi doesn't know an OpenAI model called ${id}`);
  const baseUrl = "http://gateway:8080/v1";
  return createProvider({
    id: "openai",
    name: "OpenAI",
    baseUrl,
    auth: { apiKey: { name: "OpenAI", resolve: async () => ({ auth: { apiKey: "the-gateway-adds-it" } }) } },
    models: [{ ...model, baseUrl }],
    api: openAIResponsesApi(),
  });
}
