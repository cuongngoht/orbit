// WHAT IS MEANT ONCE IS SENT ONCE (0.9.0). A command that makes something carries a key that names the one time a person
// means it. When no answer came -- or none of Orbit's own -- nobody knows whether it was made: the same request goes out
// again under the same key, and is answered with what was made then. Once Orbit answered, whatever it said, the next press
// is a new time; and so is a request of other words.
import { useCallback, useRef } from "react";
import { ApiError, newIdempotencyKey } from "../services/api";

const isAnswer = (err: unknown): boolean => err instanceof ApiError && err.status < 500;

export type SendOnce = <T>(body: unknown, send: (key: string) => Promise<T>) => Promise<T>;

export function useOnce(): SendOnce {
  const open = useRef<{ body: string; key: string } | null>(null);
  return useCallback(async <T>(body: unknown, send: (key: string) => Promise<T>): Promise<T> => {
    const text = JSON.stringify(body);
    if (open.current?.body !== text) open.current = { body: text, key: newIdempotencyKey() };
    try {
      const answer = await send(open.current.key);
      open.current = null;
      return answer;
    } catch (err) {
      if (isAnswer(err)) open.current = null;
      throw err;
    }
  }, []);
}
