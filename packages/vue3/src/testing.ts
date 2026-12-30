// Public entry for `@inertiajs/vue3/testing`. Import the adapter's runtime code only through './index',
// so the bundled entry shares the adapter's state instead of bundling a second copy of it.
import {
  HttpClient,
  mergeTestPages,
  Page,
  PageProps,
  TestPage,
  testScopes,
} from "@inertiajs/core";
import { isEqual } from "es-toolkit";
import {
  defineComponent,
  getCurrentInstance,
  h,
  markRaw,
  onMounted,
  onUnmounted,
  PropType,
  shallowRef,
  toRaw,
  type Component,
  type DefineComponent,
} from "vue";
import type { InertiaAppProps } from "./app";
import { App, plugin } from "./index";

type ResolvedComponent = DefineComponent | Component;
type ComponentResolver = (
  name: string,
  page?: Page,
) =>
  | ResolvedComponent
  | Promise<ResolvedComponent>
  | { default: ResolvedComponent };

export interface InertiaTestAppProps<
  SharedProps extends PageProps = PageProps,
> {
  /**
   * The page the app starts on. Anything left out gets a sensible default,
   * and `url` decides where the in-memory history starts.
   */
  page?: TestPage<SharedProps>;
  /** The component to render for the initial page. Defaults to resolving `page.component`. */
  component?: ResolvedComponent;
  /** Resolves page components by name, needed when the app navigates to other pages. */
  resolve?: ComponentResolver;
  /**
   * Answers the app's requests, usually a fake server from `createFakeServer()`.
   * Without one, requests go to the network as usual.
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
  module: ResolvedComponent | { default: ResolvedComponent },
): ResolvedComponent =>
  typeof module === "object" && module !== null && "default" in module
    ? module.default
    : (module as ResolvedComponent);

/**
 * Renders Inertia without a server. Each app runs in its own isolated scope with in-memory
 * history and session storage, so tests and stories can't affect each other. Content in the
 * default slot is rendered instead of the page component.
 */
const testAppProps = {
  page: {
    type: Object as PropType<InertiaTestAppProps["page"]>,
    required: false,
  },
  component: {
    type: [Object, Function] as PropType<ResolvedComponent>,
    required: false,
  },
  resolve: { type: Function as PropType<ComponentResolver>, required: false },
  server: { type: Object as PropType<HttpClient>, required: false },
  addressBar: { type: Boolean, required: false, default: false },
  titleCallback: {
    type: Function as PropType<InertiaAppProps["titleCallback"]>,
    required: false,
  },
  defaultLayout: {
    type: Function as PropType<InertiaAppProps["defaultLayout"]>,
    required: false,
  },
};

const TestApp = defineComponent({
  name: "InertiaTestAppInstance",
  props: { ...testAppProps, owner: { type: Object, required: true } },
  setup(props, { slots }) {
    const app = getCurrentInstance()?.appContext.app;

    if (app && !("$inertia" in app.config.globalProperties)) {
      app.use(plugin);
    }

    const owner = props.owner;

    // The scope has to exist before <App> sets up, as that's when the router initializes
    testScopes.acquire(owner, {
      url: props.page?.url ?? "/",
      server: props.server,
      addressBar: props.addressBar,
    });

    onMounted(() => testScopes.mount(owner));
    onUnmounted(() => testScopes.release(owner));

    const initialPage = makePage(props.page);
    const slotPage = slots.default
      ? markRaw(
          defineComponent({
            name: "InertiaTestSlot",
            render: () => slots.default!(),
          }),
        )
      : null;

    const resolveComponent = async (
      name: string,
      page?: Page,
    ): Promise<ResolvedComponent> => {
      if (slotPage) {
        return slotPage;
      }

      if (props.resolve) {
        return unwrap(await props.resolve(name, page));
      }

      if (props.component && name === initialPage.component) {
        return props.component;
      }

      throw new Error(
        `Inertia can't resolve the "${name}" page component. Pass a \`resolve\` prop to <InertiaTestApp>.`,
      );
    };

    // Like createInertiaApp, the initial page component is resolved before the app renders
    const initialComponent = shallowRef<ResolvedComponent | null>(
      slotPage ?? props.component ?? null,
    );

    const failure = shallowRef<{ error: unknown } | null>(null);

    if (!slotPage && !props.component) {
      resolveComponent(initialPage.component, initialPage).then(
        (component) => {
          initialComponent.value = markRaw(component);
        },
        (error) => {
          failure.value = { error };
        },
      );
    }

    return () => {
      if (failure.value) {
        // Thrown while rendering, so onErrorCaptured sees a page component that failed to load
        throw failure.value.error;
      }

      return initialComponent.value
        ? h(App, {
            initialPage,
            initialComponent: initialComponent.value as DefineComponent,
            resolveComponent: resolveComponent as (
              name: string,
            ) => Promise<DefineComponent>,
            titleCallback: props.titleCallback,
            defaultLayout: props.defaultLayout,
            serverRendered: false,
          })
        : null;
    };
  },
});

/**
 * Renders Inertia without a server. Each app runs in its own isolated scope with in-memory
 * history and session storage, so tests and stories can't affect each other. Content in the
 * default slot is rendered instead of the page component. Rendering it with another `page`
 * or `server` starts a new app.
 */
export const InertiaTestApp = defineComponent({
  name: "InertiaTestApp",
  props: testAppProps,
  setup(props, { slots }) {
    let current = { key: 0, owner: {}, page: props.page, server: props.server };

    return () => {
      if (
        current.server !== props.server ||
        !isEqual(toRaw(current.page), toRaw(props.page))
      ) {
        // Another page or server means another app. Vue sets the new one up before the old one
        // unmounts, so the old scope is released first to make way for it.
        testScopes.release(current.owner);
        current = {
          key: current.key + 1,
          owner: {},
          page: props.page,
          server: props.server,
        };
      }

      return h(
        TestApp,
        { ...props, owner: current.owner, key: current.key },
        slots,
      );
    };
  },
});

export interface InertiaStoryParameters<
  SharedProps extends PageProps = PageProps,
> {
  inertia?: InertiaTestAppProps<SharedProps>;
}

/**
 * A Storybook decorator that renders each story inside its own <InertiaTestApp>.
 * Configure the page per story with `parameters.inertia`.
 */
export function withInertia(defaults: InertiaTestAppProps = {}) {
  return (
    story: () => Component,
    context: { parameters?: InertiaStoryParameters },
  ): Component => {
    const options = context.parameters?.inertia ?? {};

    return defineComponent({
      name: "InertiaStory",
      render: () =>
        h(
          InertiaTestApp,
          {
            ...defaults,
            ...options,
            page: mergeTestPages(
              defaults.page,
              options.page,
            ) as InertiaTestAppProps["page"],
          },
          { default: () => h(story()) },
        ),
    });
  };
}

export * from "@inertiajs/core/testing";
