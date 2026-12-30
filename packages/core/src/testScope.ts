import { config } from "./config";
import { environment, MemoryHistory, MemoryStorage } from "./environment";
import { eventHandler } from "./eventHandler";
import { snapshotHead } from "./head";
import { history } from "./history";
import { http } from "./http";
import { HttpCancelledError, HttpResponseError } from "./httpErrors";
import { httpHandlers } from "./httpHandlers";
import { resetInfiniteScrollQueryString } from "./infiniteScroll/queryString";
import { stringifyJson } from "./json";
import { page } from "./page";
import { polls } from "./polls";
import { prefetchedRequests } from "./prefetched";
import { progress } from "./progress";
import { Response as InertiaResponse } from "./response";
import type { Router } from "./router";
import type {
  HttpClient,
  HttpRequestConfig,
  HttpResponse,
  Page,
  PageProps,
} from "./types";

/** A page to start a test app on. Everything is optional, and `props.errors` defaults to `{}`. */
export type TestPage<SharedProps extends PageProps = PageProps> = Partial<
  Omit<Page<SharedProps>, "props">
> & {
  props?: Partial<Page<SharedProps>["props"]> & PageProps;
};

export interface TestScopeOptions {
  /** The URL the scope starts on. Relative URLs resolve against the current origin. Defaults to `/`. */
  url?: string;
  /** The HTTP client the scope's requests go to, usually a fake server. */
  server?: HttpClient;
  /**
   * Shows the scope's URL in the browser's address bar, for code that reads `window.location`,
   * such as building a link from the current query. The address the browser had comes back when
   * the scope ends. Off by default, as reloading the page while it's on loads the app's URL, which
   * Storybook and test runners don't serve.
   */
  addressBar?: boolean;
}

export interface TestScope {
  /** The in-memory history the scope navigates in. */
  readonly history: MemoryHistory;
  /** The in-memory session storage the scope uses. */
  readonly sessionStorage: Storage;
  /** Tears the scope down and restores Inertia's state from before the scope started. Safe to call twice. */
  dispose(): void;
}

let activeScope: TestScope | null = null;

const hasPrecognitionHeader = (headers: HeadersInit | undefined): boolean =>
  new Headers(headers).get("Precognition") === "true";

/**
 * Precognition sends its requests with `fetch`, so inside a test scope they're handed to the
 * scope's HTTP client instead, the same one Inertia's own requests go to.
 */
const routePrecognitionRequestsToHttpClient = (): VoidFunction => {
  const originalFetch = window.fetch;

  const scopedFetch: typeof window.fetch = async (input, init) => {
    if (!hasPrecognitionHeader(init?.headers)) {
      return originalFetch(input, init);
    }

    const config: HttpRequestConfig = {
      method: (
        init?.method ?? "get"
      ).toLowerCase() as HttpRequestConfig["method"],
      url: input instanceof Request ? input.url : input.toString(),
      data: init?.body ?? undefined,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      signal: init?.signal ?? undefined,
    };

    const toFetchResponse = ({ status, data, headers }: HttpResponse) =>
      new Response(
        status === 204 || data === ""
          ? null
          : typeof data === "string"
            ? data
            : stringifyJson(data),
        {
          status,
          headers,
        },
      );

    try {
      return toFetchResponse(await http.getClient().request(config));
    } catch (error) {
      if (error instanceof HttpResponseError) {
        return toFetchResponse(error.response);
      }

      if (error instanceof HttpCancelledError) {
        throw new DOMException("The operation was aborted.", "AbortError");
      }

      throw error;
    }
  };

  window.fetch = scopedFetch;

  return () => {
    if (window.fetch === scopedFetch) {
      window.fetch = originalFetch;
    }
  };
};
const resetCallbacks = new Set<VoidFunction>();

/**
 * @internal Lets adapters reset their own module state whenever a test scope starts or ends.
 */
export function onTestScopeReset(callback: VoidFunction): VoidFunction {
  resetCallbacks.add(callback);

  return () => resetCallbacks.delete(callback);
}

/**
 * @internal The scope that is currently active, if any.
 */
export function activeTestScope(): TestScope | null {
  return activeScope;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  Object.getPrototypeOf(value) === Object.prototype;

const mergeProps = (
  defaults: Record<string, unknown>,
  overrides: Record<string, unknown>,
): Record<string, unknown> =>
  Object.fromEntries(
    [...new Set([...Object.keys(defaults), ...Object.keys(overrides)])].map(
      (key) => [
        key,
        isPlainObject(defaults[key]) && isPlainObject(overrides[key])
          ? mergeProps(defaults[key], overrides[key])
          : key in overrides
            ? overrides[key]
            : defaults[key],
      ],
    ),
  );

/**
 * @internal Merges a story's page into the decorator's defaults. Props merge deeply, so a story
 * can override one shared prop like `auth.user` and keep the rest. Arrays are replaced, not merged.
 */
export function mergeTestPages(
  defaults: TestPage = {},
  overrides: TestPage = {},
): TestPage {
  return {
    ...defaults,
    ...overrides,
    props: mergeProps(defaults.props ?? {}, overrides.props ?? {}),
  };
}

/**
 * Keeps the address bar on the memory history's URL. Only the path, query and hash change, since
 * the browser refuses other origins, and the browser's own history state stays as it was.
 */
const showInAddressBar = (memoryHistory: MemoryHistory): VoidFunction => {
  const original = window.location.href;
  const show = (location: URL) => {
    if (location.origin === window.location.origin) {
      window.history.replaceState(
        window.history.state,
        "",
        location.pathname + location.search + location.hash,
      );
    }
  };

  show(memoryHistory.location);
  memoryHistory.onChange(show);

  return () => {
    memoryHistory.onChange(null);
    window.history.replaceState(window.history.state, "", original);
  };
};

/** Inertia's error modal lives outside the app, so it has to be removed along with the scope. */
const removeErrorDialogs = () => {
  document
    .querySelectorAll<HTMLDialogElement>("dialog#inertia-error-dialog")
    .forEach((dialog) => {
      dialog.close();
      dialog.remove();
    });
};

const resetState = (router: Router) => {
  // Listeners go first, so nothing from the previous scope hears its own requests being cancelled
  eventHandler.reset();
  router.reset();
  polls.clear();
  prefetchedRequests.removeAll();
  history.reset();
  page.reset();
  InertiaResponse.reset();
  resetInfiniteScrollQueryString();
  progress.hideCount = 0;
  resetCallbacks.forEach((callback) => callback());
};

/**
 * @internal Use `createTestScope` from `@inertiajs/core/testing` instead.
 */
export function createTestScope(
  router: Router,
  { url = "/", server, addressBar = false }: TestScopeOptions = {},
): TestScope {
  if (activeScope) {
    throw new Error(
      "An Inertia test scope is already active. Dispose it before creating another one. " +
        "Inertia can only isolate one app per page, so render stories and tests that run at the same time in separate iframes.",
    );
  }

  const restoreConfig = config.snapshot();
  const restoreHttpHandlers = httpHandlers.snapshot();
  const httpClient = http.getClient();
  const restoreHead = snapshotHead();
  const memoryHistory = new MemoryHistory(url);
  const sessionStorage = new MemoryStorage();

  environment.use({ history: memoryHistory, sessionStorage });
  resetState(router);

  if (server) {
    http.setClient(server);
  }

  const restoreFetch = routePrecognitionRequestsToHttpClient();
  const restoreAddressBar = addressBar
    ? showInAddressBar(memoryHistory)
    : () => {};

  const scope: TestScope = {
    history: memoryHistory,
    sessionStorage,
    dispose() {
      if (activeScope !== scope) {
        return;
      }

      activeScope = null;
      restoreFetch();
      restoreAddressBar();
      // Cancel the scope's visits while it's still in place, so their callbacks can't reach the real browser
      resetState(router);
      memoryHistory.dispose();
      environment.restore();
      resetState(router);
      restoreConfig();
      restoreHttpHandlers();
      http.setClient(httpClient);
      removeErrorDialogs();
      restoreHead();
    },
  };

  activeScope = scope;

  return scope;
}

type ScopeOwnership = {
  owner: object;
  scope: TestScope;
  mounted: boolean;
  releaseTimer: ReturnType<typeof setTimeout> | null;
};

let ownership: ScopeOwnership | null = null;

const disposeOwnedScope = () => {
  if (ownership) {
    clearTimeout(ownership.releaseTimer ?? undefined);
    ownership.scope.dispose();
    ownership = null;
  }
};

/**
 * @internal Lets the adapters' test components own a scope across their lifecycle. Components
 * acquire the scope while rendering (before the router initializes), mark it mounted once
 * they're on screen, and release it when they unmount. Releasing is deferred a tick, so
 * frameworks that remount right away (like React's Strict Mode) keep the same scope.
 */
export const testScopeOwnership = {
  acquire(router: Router, owner: object, options: TestScopeOptions): TestScope {
    if (ownership?.owner === owner) {
      return ownership.scope;
    }

    if (ownership && (!ownership.mounted || ownership.releaseTimer)) {
      // The previous owner never made it on screen, or is on its way out
      disposeOwnedScope();
    }

    const scope = createTestScope(router, options);

    ownership = { owner, scope, mounted: false, releaseTimer: null };

    return scope;
  },

  /**
   * Whether another owner that is on screen holds the scope. A component that replaces another in
   * the same render sees this until the one it replaces unmounts and releases the scope.
   */
  heldByOther(owner: object): boolean {
    return (
      !!ownership &&
      ownership.owner !== owner &&
      ownership.mounted &&
      !ownership.releaseTimer
    );
  },

  mount(owner: object): void {
    if (ownership?.owner === owner) {
      ownership.mounted = true;
      clearTimeout(ownership.releaseTimer ?? undefined);
      ownership.releaseTimer = null;
    }
  },

  release(owner: object): void {
    if (ownership?.owner === owner && !ownership.releaseTimer) {
      ownership.releaseTimer = setTimeout(disposeOwnedScope);
    }
  },
};
