// What is meant once is made once: the key of a command stays the same until Orbit answered it.
import { renderHook } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { ApiError } from "../services/api";
import { useOnce } from "./useOnce";

describe("a command that makes something, under the key of the one time it is meant", () => {
  // What `send` was handed each time, and how each ends.
  const asked = () => {
    const { result } = renderHook(() => useOnce());
    const keys: string[] = [];
    const send = (body: unknown, ends: () => unknown) =>
      result.current(body, async (key) => {
        keys.push(key);
        return ends();
      });
    return { keys, send };
  };
  const fails = (err: unknown) => () => {
    throw err;
  };

  test("no answer came, or none of Orbit's own: asked again it goes out under the same key", async () => {
    const { keys, send } = asked();
    await expect(send({ goal: "a" }, fails(new TypeError("Failed to fetch")))).rejects.toThrow("Failed to fetch");
    await expect(send({ goal: "a" }, fails(new ApiError(502, "bad_gateway", "Bad gateway")))).rejects.toThrow("Bad gateway");
    expect(await send({ goal: "a" }, () => "made")).toBe("made");
    expect(new Set(keys).size).toBe(1);
  });

  test("once Orbit answered, the next press is a new time: whether it was made, or refused", async () => {
    const { keys, send } = asked();
    await send({ goal: "a" }, () => "made");
    await expect(send({ goal: "a" }, fails(new ApiError(409, "preview_changed", "Look again")))).rejects.toThrow("Look again");
    await send({ goal: "a" }, () => "made");
    expect(new Set(keys).size).toBe(3);
  });

  test("other words are another request, even when nothing is known of the one before", async () => {
    const { keys, send } = asked();
    await expect(send({ goal: "a" }, fails(new TypeError("Failed to fetch")))).rejects.toThrow();
    await send({ goal: "b" }, () => "made");
    expect(keys[0]).not.toBe(keys[1]);
  });
});
