import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { Page } from "@playwright/test";
import { openInitialPractice } from "../public-demo/initial-practice-navigation";

const url = "https://127.0.0.1:8443/practice";
const code = "net::ERR_NETWORK_CHANGED";
const interrupted = new Error(`page.goto: ${code} at ${url}\nCall log:`);

function harness() {
  const events = new EventEmitter();
  const frame = { url: () => url };
  const request = {
    url: () => url, method: () => "GET", frame: () => frame,
    resourceType: () => "document", isNavigationRequest: () => true,
    redirectedFrom: () => null, failure: () => ({ errorText: code }),
  };
  const response = { url: () => url, status: () => 200, request: () => request };
  const state = { url: "about:blank", calls: 0 };
  const observe = () => {};
  events.on("request", observe);
  function checkCleanup() {
    assert.deepEqual(events.eventNames(), ["request"]);
    assert.deepEqual(events.listeners("request"), [observe]);
  }
  function run(navigate: (attempt: number) => unknown) {
    const page = Object.assign(events, {
      url: () => state.url, mainFrame: () => frame,
      goto: async (path: string) => {
        assert.equal(path, "/practice");
        if (state.calls) checkCleanup();
        const result = navigate(++state.calls);
        state.url = url;
        return result;
      },
    });
    return openInitialPractice(page as unknown as Page).finally(checkCleanup);
  }
  function fail() {
    events.emit("request", request);
    events.emit("requestfailed", request);
    throw interrupted;
  }
  return { run, events, frame, state, request, response, fail };
}

test("a normal practice visit needs only one navigation", async () => {
  const h = harness();
  await h.run(() => h.response);
  assert.equal(h.state.calls, 1);
});

for (const late of [false, true]) {
  test(`a single interrupted document GET can recover (late failure event: ${late})`, async t => {
    const notice = t.mock.method(console, "error", () => {});
    const h = harness();
    await h.run(attempt => {
      if (attempt === 2) return h.response;
      h.events.emit("request", h.request);
      const signal = () => h.events.emit("requestfailed", h.request);
      if (late) setImmediate(signal); else signal();
      h.state.url = "chrome-error://chromewebdata/";
      throw interrupted;
    });
    assert.equal(h.state.calls, 2);
    assert.deepEqual(notice.mock.calls.map(c => c.arguments), [["PUBLIC_DEMO_INITIAL_GET_RETRY"]]);
  });
}

test("a second failure propagates without another attempt", async t => {
  t.mock.method(console, "error", () => {});
  const h = harness();
  const second = new Error(interrupted.message);
  await assert.rejects(h.run(n => { if (n === 1) h.fail(); throw second; }), error => error === second);
  assert.equal(h.state.calls, 2);
});

test("neither visit tolerates an HTTP error, missing response, wrong target or redirect", async t => {
  t.mock.method(console, "error", () => {});
  for (const attempt of [1, 2]) {
    const h = harness();
    for (const result of [null, ...[429, 503].map(status => ({ ...h.response, status: () => status })),
      { ...h.response, url: () => url + "/other" },
      { ...h.response, request: () => ({ ...h.request, redirectedFrom: () => h.request }) }]) {
      const visit = harness();
      await assert.rejects(visit.run(n => n < attempt ? visit.fail() : result), /Expected direct HTTP 200/);
      assert.equal(visit.state.calls, attempt);
    }
  }
});

test("other navigation failures are never retried, even alongside a network-change signal", async () => {
  for (const message of ["Timeout 30000ms exceeded", "net::ERR_CERT_INVALID", "net::ERR_CONNECTION_REFUSED",
    "net::ERR_ABORTED", `${code} at ${url}/other`]) {
    const h = harness();
    const error = new Error(`page.goto: ${message}`);
    await assert.rejects(h.run(() => {
      h.events.emit("request", h.request);
      h.events.emit("requestfailed", h.request);
      throw error;
    }), e => e === error);
    assert.equal(h.state.calls, 1);
  }
});

test("ambiguous or non-initial navigation is not recoverable", async t => {
  const notice = t.mock.method(console, "error", () => {});
  for (const scenario of ["nonblank", "missing", "unrelated", "redirect", "method", "url", "frame", "resource",
    "other failure", "response", "commit", "extra request", "late traffic"]) {
    const h = harness();
    const { events, request } = h;
    if (scenario === "nonblank") h.state.url = url;
    await assert.rejects(h.run(() => {
      switch (scenario) {
        case "redirect": Object.assign(request, { redirectedFrom: () => ({}) }); break;
        case "method": request.method = () => "POST"; break;
        case "url": request.url = () => "https://example.org/practice"; break;
        case "frame": request.frame = () => ({ url: () => url }); break;
        case "resource": request.resourceType = () => "fetch"; break;
        case "other failure": request.failure = () => ({ errorText: "net::ERR_ABORTED" }); break;
        case "response": events.emit("response", h.response); break;
        case "commit": events.emit("framenavigated", h.frame); break;
        case "extra request": events.emit("request", request); break;
        case "late traffic": setImmediate(() => events.emit("request", request)); break;
      }
      events.emit("request", request);
      if (scenario !== "missing") events.emit("requestfailed", scenario === "unrelated" ? { ...request } : request);
      throw interrupted;
    }), error => error === interrupted, scenario);
    assert.equal(h.state.calls, 1, scenario);
  }
  assert.equal(notice.mock.callCount(), 0);
});
