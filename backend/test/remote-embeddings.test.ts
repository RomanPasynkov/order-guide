import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { dimensions, dot, openRemoteEmbedder } from "../src/embeddings/model.ts";

test("remote Qwen formats queries and normalizes vectors in input order", async (t) => {
  const received: string[][] = [];
  let badVector = false;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { input } = JSON.parse(Buffer.concat(chunks).toString());
    received.push(input);
    const data = input.map((_: string, index: number) => ({
      index,
      embedding: badVector ? [1] : Array.from({ length: dimensions }, (_, i) => i === index ? 0.5 : 0),
    })).reverse();
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data }));
  });
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  const embedder = openRemoteEmbedder(`http://127.0.0.1:${address.port}/v1/embeddings`);

  const [first, second] = await embedder.encode("passage", ["Лосось", "Тунец"]);
  assert.deepEqual(received[0], ["Лосось", "Тунец"]);
  assert.equal(first[0], 1);
  assert.equal(second[1], 1);

  const [query] = await embedder.encode("query", ["роллы с лососем"]);
  assert.match(received[1][0], /^Instruct: .*\nQuery: роллы с лососем$/);
  assert.equal(dot(query, query), 1);

  badVector = true;
  await assert.rejects(embedder.encode("query", ["роллы"]), /384/);
});
