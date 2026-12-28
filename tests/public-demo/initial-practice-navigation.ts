import { setTimeout as delay } from "node:timers/promises";
import type { Frame, Page, Request } from "@playwright/test";

const practice = "https://127.0.0.1:8443/practice";
const networkChanged = "net::ERR_NETWORK_CHANGED";

async function visit(page: Page) {
  const response = await page.goto("/practice");
  if (response?.status() !== 200 || response.url() !== practice || page.url() !== practice ||
      response.request().redirectedFrom()) {
    throw new Error(`Expected direct HTTP 200 for /practice; received ${response?.status() ?? "no response"}`);
  }
}

// Only a single failed local document request, before any response or app activity,
// can be repeated. Never replay a test, submission, or provider operation.
export async function openInitialPractice(page: Page) {
  if (page.url() !== "about:blank") return visit(page);

  const requests: Request[] = [];
  const failures: Request[] = [];
  let receivedOrCommitted = false;
  const requested = (request: Request) => { requests.push(request); };
  const failed = (request: Request) => { failures.push(request); };
  const responded = () => { receivedOrCommitted = true; };
  const navigated = (frame: Frame) => {
    // Chromium can commit its own error page after the failed GET.
    if (frame.url() !== "chrome-error://chromewebdata/") receivedOrCommitted = true;
  };
  page.on("request", requested);
  page.on("requestfailed", failed);
  page.on("response", responded);
  page.on("framenavigated", navigated);
  try {
    return await visit(page);
  } catch (error) {
    if (!(error instanceof Error) || error.message.split("\n", 1)[0] !== `page.goto: ${networkChanged} at ${practice}`) {
      throw error;
    }
    // requestfailed may arrive after goto rejects. Keep observing during the pause.
    await delay(250);
    const [request] = requests;
    if (receivedOrCommitted || requests.length !== 1 || failures.length !== 1 || failures[0] !== request ||
        request.failure()?.errorText !== networkChanged || request.url() !== practice || request.method() !== "GET" ||
        !request.isNavigationRequest() || request.resourceType() !== "document" || request.redirectedFrom() ||
        request.frame() !== page.mainFrame()) throw error;
  } finally {
    page.off("request", requested);
    page.off("requestfailed", failed);
    page.off("response", responded);
    page.off("framenavigated", navigated);
  }
  console.error("PUBLIC_DEMO_INITIAL_GET_RETRY");
  await visit(page);
}
