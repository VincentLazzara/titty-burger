// Server-sent events for the streaming assistant functions: `event: <name>` and one JSON `data` line.
// The stream also keeps the connection busy while Claude works (the Edge idle timeout is 150 s).

export type Send = (event: string, data: unknown) => void;

export function sse(run: (send: Send) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send: Send = (event, data) =>
        controller.enqueue(
          encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
        );
      try {
        await run(send);
      } catch (e) {
        console.error("assistant stream failed", e);
        send("error", { error: "internal" });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
    },
  });
}

/** The events of an SSE body (tests and clients). */
export function parseEvents(text: string): { event: string; data: unknown }[] {
  return text.split("\n\n").filter((c) => c.trim()).map((chunk) => {
    const event = /^event: (.*)$/m.exec(chunk)?.[1] ?? "message";
    const data = /^data: (.*)$/m.exec(chunk)?.[1];
    return { event, data: data ? JSON.parse(data) : null };
  });
}
