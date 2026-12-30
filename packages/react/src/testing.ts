// Public entry for `@inertiajs/react/testing`. Import the adapter's runtime code only through './index',
// so the bundled entry shares the adapter's state instead of bundling a second copy of it.
import {
  HttpClient,
  mergeTestPages,
  Page,
  PageProps,
  TestPage,
  TestScope,
  testScopes,
} from "@inertiajs/core";
import { isEqual } from "es-toolkit";
import {
  createElement,
  Fragment,
  ReactElement,
  ReactNode,
  useEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import type { InertiaAppProps } from "./App";
import { App } from "./index";
import type { ReactComponent } from "./types";

export interface InertiaTestAppProps<
  SharedProps extends PageProps = PageProps,
> {
  /**
   * The page the app starts on. Anything left out gets a sensible default,
   * and `url` decides where the in-memory history starts.
   */
  page?: TestPage<SharedProps>;
  /** The component to render for the initial page. Defaults to resolving `page.component`. */
  component?: ReactComponent;
  /** Resolves page components by name, needed when the app navigates to other pages. */
  resolve?: (
    name: string,
    page?: Page,
  ) => ReactComponent | Promise<ReactComponent> | { default: ReactComponent };
  /** Rendered instead of the page component, for stories and tests of a single component. */
  children?: ReactNode;
  /**
   * Answers the app's requests, usually a fake server from `createFakeServer()`
   * in `@inertiajs/core/testing`. Without one, requests go to the network as usual.
   */
  server?: HttpClient;
  /**
   * Shows the app's URL in the browser's address bar while it's mounted, for code that reads
   * `window.location`. See `TestScopeOptions.addressBar`.
   */
  addressBar?: boolean;
  titleCallback?: InertiaAppProps["titleCallback"];
  defaultLayout?: InertiaAppProps["defaultLayout"];
}

const makePage = (page: TestPage = {}): Page =>
  ({
    component: "Page",
    url: "/",
    version: null,
    flash: {},
    rescuedProps: [],
    rememberedState: {},
    ...page,
    props: { errors: {}, ...page.props },
  }) as Page;

const unwrap = (
  module: ReactComponent | { default: ReactComponent },
): ReactComponent => ("default" in module ? module.default : module);

type TestAppProps = Omit<
  InertiaTestAppProps,
  "page" | "server" | "addressBar"
> & { initialPage: Page };

/** One app inside one scope. A new scope remounts it through its key. */
function TestApp({
  initialPage,
  component,
  resolve,
  children,
  titleCallback,
  defaultLayout,
}: TestAppProps): ReactElement {
  const pending = useRef<Promise<
    ReactComponent | { default: ReactComponent }
  > | null>(null);

  // Like createInertiaApp, the initial page component is resolved before the app renders
  const [initialComponent, setInitialComponent] =
    useState<ReactComponent | null>(() => {
      if (children !== undefined) {
        return Fragment;
      }

      if (component || !resolve) {
        return component ?? null;
      }

      const resolved = resolve(initialPage.component, initialPage);

      if (resolved instanceof Promise) {
        // Strict Mode calls this twice, so a rejection of the copy that isn't awaited must not go unhandled
        resolved.catch(() => {});
        pending.current = resolved;
        return null;
      }

      return unwrap(resolved);
    });
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);

  useEffect(() => {
    pending.current?.then(
      (resolved) => setInitialComponent(() => unwrap(resolved)),
      (error) => setFailure({ error }),
    );
  }, []);

  if (failure) {
    // Thrown while rendering, so error boundaries see a page component that failed to load
    throw failure.error;
  }

  const resolveComponent = async (
    name: string,
    page?: Page,
  ): Promise<ReactComponent> => {
    if (resolve) {
      return unwrap(await resolve(name, page));
    }

    if (component && name === initialPage.component) {
      return component;
    }

    if (children !== undefined) {
      return Fragment;
    }

    throw new Error(
      `Inertia can't resolve the "${name}" page component. Pass a \`resolve\` prop to <InertiaTestApp>.`,
    );
  };

  if (!initialComponent) {
    return createElement(Fragment);
  }

  return createElement(App, {
    initialPage,
    initialComponent,
    resolveComponent,
    titleCallback,
    defaultLayout,
    children: children !== undefined ? () => children : undefined,
  } as InertiaAppProps);
}

/**
 * Renders Inertia without a server. Each app runs in its own isolated scope with in-memory
 * history and session storage, so tests and stories can't affect each other. Rendering it
 * again with another `page` or `server` starts a new app.
 */
export function InertiaTestApp<SharedProps extends PageProps = PageProps>({
  page: pageOverrides,
  server,
  addressBar,
  ...props
}: InertiaTestAppProps<SharedProps>): ReactElement {
  const instance = useRef<{
    owner: object;
    page?: TestPage<SharedProps>;
    server?: HttpClient;
  } | null>(null);

  if (
    !instance.current ||
    instance.current.server !== server ||
    !isEqual(instance.current.page, pageOverrides)
  ) {
    // Another page or server means another app, so the current scope makes way for a new one
    if (instance.current) {
      testScopes.release(instance.current.owner);
    }

    instance.current = { owner: {}, page: pageOverrides, server };
  }

  const { owner } = instance.current;
  const booted = useRef<{ scope: TestScope; page: Page; key: number } | null>(
    null,
  );
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  const scopeOptions = { url: pageOverrides?.url ?? "/", server, addressBar };

  // An app that replaces another in the same render, such as one under a new key, renders before
  // the other unmounts, so it waits for that app to release the scope
  const waiting = testScopes.heldByOther(owner);

  // The scope has to exist before <App> renders, as that's when the router initializes
  const scope = waiting ? null : testScopes.acquire(owner, scopeOptions);

  if (scope && booted.current?.scope !== scope) {
    // A new scope needs a fresh <App>, as the old one holds the previous scope's page
    booted.current = {
      scope,
      page: makePage(pageOverrides as TestPage),
      key: nextAppKey++,
    };
  }

  useEffect(() => {
    if (waiting) {
      // The replaced app has released the scope by now. If another app still holds it, two apps
      // are on screen at once, and this throws.
      testScopes.acquire(owner, scopeOptions);
      rerender();
    }

    testScopes.mount(owner);

    return () => testScopes.release(owner);
  }, [owner]);

  if (!booted.current) {
    return createElement(Fragment);
  }

  return createElement(TestApp, {
    key: booted.current.key,
    initialPage: booted.current.page,
    ...props,
  });
}

let nextAppKey = 0;

export interface InertiaStoryParameters<
  SharedProps extends PageProps = PageProps,
> {
  inertia?: Omit<InertiaTestAppProps<SharedProps>, "children">;
}

/**
 * A Storybook decorator that renders each story inside its own <InertiaTestApp>.
 * Configure the page per story with `parameters.inertia`.
 */
export function withInertia(
  defaults: Omit<InertiaTestAppProps, "children"> = {},
) {
  return (
    Story: () => ReactNode,
    context: { parameters?: InertiaStoryParameters },
  ): ReactElement => {
    const options = context.parameters?.inertia ?? {};

    return createElement(InertiaTestApp, {
      ...defaults,
      ...options,
      page: mergeTestPages(defaults.page, options.page),
      children: createElement(Story),
    } as InertiaTestAppProps);
  };
}

export * from "@inertiajs/core/testing";
