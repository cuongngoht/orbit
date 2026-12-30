// The time zone of this browser, and the ones a person chooses from: by the names they have now.
import { screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { renderUi } from "../testing/render";
import { browserTimeZone, TimeZoneSelect } from "./TimeZoneSelect";

afterEach(() => vi.restoreAllMocks());

const real = Intl.DateTimeFormat.prototype.resolvedOptions;
const browserSays = (timeZone: string) => {
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (this: Intl.DateTimeFormat) {
    return { ...real.call(this), timeZone };
  });
};
const offered = (): (string | null)[] => screen.getAllByRole("option").map((x) => x.getAttribute("value"));

describe("a time zone", () => {
  // Chromium says Asia/Saigon to somebody in Ho Chi Minh City.
  test("one the browser calls by its old name is told by the one it has now", () => {
    browserSays("Asia/Saigon");
    expect(browserTimeZone()).toBe("Asia/Ho_Chi_Minh");
    browserSays("Europe/Berlin");
    expect(browserTimeZone()).toBe("Europe/Berlin");
  });

  test("a browser that names none is in UTC", () => {
    browserSays("");
    expect(browserTimeZone()).toBe("UTC");
  });

  test("each place is offered once, and what was chosen under an old name stays chosen", () => {
    vi.spyOn(Intl, "supportedValuesOf").mockReturnValue(["Asia/Calcutta", "Asia/Saigon", "Europe/Berlin"]);
    const { unmount } = renderUi(<TimeZoneSelect aria-label="Time zone" value="Europe/Berlin" onChange={vi.fn()} />);
    expect(offered()).toEqual(expect.arrayContaining(["Asia/Ho_Chi_Minh", "Asia/Kolkata", "Europe/Berlin", "UTC"]));
    expect(offered().filter((z) => z === "Asia/Ho_Chi_Minh")).toHaveLength(1);
    expect(offered()).not.toContain("Asia/Saigon");
    unmount();
    renderUi(<TimeZoneSelect aria-label="Time zone" value="Asia/Saigon" onChange={vi.fn()} />);
    expect(screen.getByRole("combobox", { name: "Time zone" })).toHaveValue("Asia/Saigon");
  });
});
