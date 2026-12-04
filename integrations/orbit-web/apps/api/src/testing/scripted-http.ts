// A SCRIPTED WAY OUT FOR TESTS (0.8.2): the HttpPort a mailbox provider's adapter is built with, answering each request
// with the next answer the test scripted -- an answer, an error to throw (as the pinned egress client throws one), or a
// function of the request -- and keeping every request it was asked.
import type { HttpAnswer, HttpPort, HttpRequest } from "../contexts/email/infrastructure/http.js";

export type Scripted = HttpAnswer | Error | ((r: HttpRequest) => HttpAnswer);

export interface ScriptedHttp {
  port: HttpPort;
  asked: HttpRequest[];
  // More answers, after those still scripted.
  then(...answers: Scripted[]): void;
}

export const json = (status: number, body: unknown, headers: Record<string, string> = {}): HttpAnswer => ({
  status,
  headers: { "content-type": "application/json; charset=utf-8", ...headers },
  body: Buffer.from(JSON.stringify(body)),
});

export const text = (status: number, body: string, headers: Record<string, string> = {}): HttpAnswer => ({ status, headers: { "content-type": "text/html", ...headers }, body: Buffer.from(body) });

export function scriptedHttp(...answers: Scripted[]): ScriptedHttp {
  const queue = [...answers];
  const asked: HttpRequest[] = [];
  const port: HttpPort = async (r) => {
    asked.push(r);
    const next = queue.shift();
    if (next === undefined) throw new Error(`no answer was scripted for ${r.method} ${r.url}`);
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(r) : next;
  };
  return { port, asked, then: (...more) => void queue.push(...more) };
}

// A way out that answers by address, for requests made at once in whatever order they come: the first route whose
// address is the request's (a string) or matches it (a pattern). A request no route answers fails the test.
export function routedHttp(routes: Array<[string | RegExp, Scripted]>): { port: HttpPort; asked: HttpRequest[] } {
  const asked: HttpRequest[] = [];
  const port: HttpPort = async (r) => {
    asked.push(r);
    const hit = routes.find(([at]) => (typeof at === "string" ? at === r.url : at.test(r.url)));
    if (hit === undefined) throw new Error(`no route answers ${r.method} ${r.url}`);
    const answer = hit[1];
    if (answer instanceof Error) throw answer;
    return typeof answer === "function" ? answer(r) : answer;
  };
  return { port, asked };
}
