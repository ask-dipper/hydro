import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { calculateCost } from "@earendil-works/pi-ai/models";

// The longest reply to ask for. It bounds what a request can cost.
const maxReplyTokens = 4096;

// Budget remembers one run's request, model and spending, in a file that survives a crash.
export class Budget {
  #file;
  #limit;
  #run;

  constructor(file, { request, model }, limit) {
    this.#file = file;
    this.#limit = limit;
    this.#run = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { request, model, spent_usd: 0 };
    if (this.#run.request !== request || this.#run.model !== model) {
      throw new Error("this run ID was used for a different request or model; use a new one");
    }
    this.#save();
  }

  get spent() { return this.#run.spent_usd; }

  // Count the most a request could cost before sending it. If the reply is lost,
  // that stays counted.
  reserve(usd) {
    if (this.spent + usd > this.#limit) return false;
    this.#add(usd);
    return true;
  }

  settle(reserved, actual) { this.#add(actual - reserved); }

  #add(usd) {
    this.#run.spent_usd = Math.max(0, this.spent + usd);
    this.#save();
  }

  #save() {
    const draft = `${this.#file}.draft`;
    const fd = openSync(draft, "w", 0o600);
    writeSync(fd, JSON.stringify(this.#run));
    fsyncSync(fd);
    closeSync(fd);
    renameSync(draft, this.#file);
  }
}

// limitSpending wraps a provider so that no request can take a run past its limit.
export function limitSpending(provider, budget) {
  const limited = (send) => (model, transcript, options) => {
    // A token is at least one byte, so this overestimates.
    const input = Buffer.byteLength(JSON.stringify(transcript));
    const { cost } = model;
    const most = (input * Math.max(cost.input, cost.cacheWrite) + maxReplyTokens * cost.output) / 1e6;
    if (!budget.reserve(most)) {
      throw new Error(`the next request could cost $${most.toFixed(4)}, which would pass the run's spending limit`);
    }
    const events = send(model, transcript, { ...options, maxTokens: maxReplyTokens, maxRetries: 0 });
    events.result().then(({ usage }) => {
      // No usage means the cost is unknown, so keep the reservation. Not every
      // provider reports a cost, so work it out from the tokens too.
      if (usage.totalTokens === 0) return;
      const priced = calculateCost(model, structuredClone(usage)).total;
      budget.settle(most, Math.max(priced, usage.cost.total));
    }, () => {});
    return events;
  };
  return {
    id: provider.id,
    name: provider.name,
    auth: provider.auth,
    getModels: () => provider.getModels(),
    stream: limited(provider.stream.bind(provider)),
    streamSimple: limited(provider.streamSimple.bind(provider)),
  };
}
