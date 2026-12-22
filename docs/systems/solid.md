# Solid 2.0 & Vite App Conventions

ytify targets **Solid 2.0** (`solid-js` 2.x, `@solidjs/web`) with `@solidjs/vite-plugin` (`start: false`, `diagnostics: true`). Solid 2.0 has breaking API changes from Solid 1.x and differs fundamentally from React.

## App Shell & Build Layout (`@solidjs/vite-plugin`)

- **`index.html`**: Root HTML shell (meta tags, icons, manifest link) loading `/src/index.tsx`.
- **`src/index.tsx`**: Client entry calling `render(() => <App />, document.body)`.
- **`src/App.tsx`**: Default-exported root component; everything in the client app lives under it.
- **Build output**: `vite build` outputs a pure client SPA to `dist/` (`dist/index.html`, hashed assets in `dist/assets/`, and `dist/sw.js`).

## Three Core Rules

1. **Props are read, not destructured; pass values, not accessors.**
   - Wrong: `function C({ name }) {}` and `<C value={count} />`
   - Right: `function C(props) { return <p>{props.name}</p>; }` and `<C value={count()} />`
2. **`createEffect` takes two functions: `compute` (tracks), then `apply` (side effects).**
   - Wrong: `createEffect(() => { el.title = count(); });`
   - Right: `createEffect(() => count(), (v) => { el.title = v; });`
3. **Stores are written through the draft.**
   - Wrong: `setStore("user", "name", "B")` or `setStore(produce((s) => ...))`
   - Right: `setStore((s) => { s.user.name = "B"; });`

## 1.x → 2.0 API Replacements

Nothing in the left column exists in Solid 2.0:

| Legacy (1.x)                                   | Solid 2.0                                                         |
| :--------------------------------------------- | :---------------------------------------------------------------- |
| `import { createStore } from "solid-js/store"` | `import { createStore } from "solid-js"`                          |
| `import { render } from "solid-js/web"`        | `import { render } from "@solidjs/web"`                           |
| `import { lazy } from "solid-js/lazy"`         | `import { lazy } from "solid-js"`                                 |
| `"jsxImportSource": "solid-js"`                | `"jsxImportSource": "@solidjs/web"`                               |
| `createEffect(fn)`                             | `createEffect(compute, apply)`                                    |
| `onMount(fn)`                                  | `onSettled(() => { setup(); return cleanup; })`                   |
| `createEffect(on(dep, fn))`                    | `createEffect(() => dep(), (v) => fn(v))`                         |
| `const [d] = createResource(id, fetchX)`       | `const d = createMemo(() => fetchX(id()))` under `<Loading>`      |
| `d.loading` / `d.error`                        | `<Loading>` or `isPending(() => d())` / `<Errored>`               |
| `refetch()`                                    | `refresh(d)` (`affects(d); refresh(d)` to read as pending)        |
| `<Suspense>` / `<SuspenseList>`                | `<Loading>` / `<Reveal>`                                          |
| `<ErrorBoundary>`                              | `<Errored fallback={(err, reset) => ...}>` (heals automatically)  |
| `<Index each={xs}>`                            | `<For each={xs} keyed={false}>`                                   |
| `batch(fn)`                                    | Not needed: updates batch per microtask; `flush()` applies now    |
| `startTransition` / `useTransition`            | Built-in transitions: `action(...)`, `isPending`, optimistic APIs |
| `createComputed`                               | `createMemo`, split `createEffect`, or `createSignal(fn)`         |
| `mergeProps` / `splitProps` / `unwrap`         | `merge` / `omit` / `snapshot`                                     |
| `produce`, `createMutable`, `modifyMutable`    | Draft setters are the default in `createStore`                    |
| `createSelector`                               | `createProjection` (or `createStore(fn)`)                         |
| `<Ctx.Provider value={v}>`                     | `<Ctx value={v}>`                                                 |
| `classList={{ a: x() }}`                       | `class={{ a: x() }}` or `class={["base", { a: x() }]}`            |
| `use:dir` / `attr:` / `on:` / `tabIndex`       | `ref={dir(x)}` / plain attributes / `onClick` / `tabindex`        |
| `onError` / `catchError`                       | `<Errored>` or `createEffect(c, { effect, error })`               |
| `from(source)` / `observable`                  | Return an `AsyncIterable` from a computation                      |

## Critical Behavioral Notes

- **`onSettled` cleanup return**: Whatever `onSettled` returns is treated as a cleanup function; returning a non-function value (such as an un-`void`ed Promise) errors in dev. Wrap async calls as `onSettled(() => { void start(); })`.
- **Reads lag writes**: `setX(1); x()` returns the previous value until the microtask completes or `flush()` is called. In tests, call `flush()` before asserting.
- **Effects never compare**: When `compute` re-runs, `apply` and the prior cleanup run again even if `compute` returned an equal value. Gate with `createMemo` inside `compute` when equality deduplication is required.
- **No writes inside tracking scopes**: Never mutate signals/stores inside `createMemo`, effect `compute`, or component bodies (dev throws). Write from event handlers, `onSettled`, or `action`.
- **No reactive reads at component top-level**: Read signals/props in JSX, a memo, an effect's `compute`, or hand a hook an accessor (`useThing(() => props.id)`; JSX props still take values). Flow callbacks (`<For>`, `<Show>`, `<Match>`) are owners, not tracking scopes: read their accessor arguments in JSX, not at the top.
- **Never silence `STRICT_READ_UNTRACKED` with `untrack`**: The value still goes stale; move the read instead. Hooks and adapters take accessors and read them inside their own memos and effects.
- **`<For>` and `<Repeat>` callbacks**: `<For>` default gives a raw item and an index accessor; `keyed={false}` gives an item accessor and a plain number. `<Repeat>` gives a plain number `i`.
- **Event handlers bind once**: `onClick={cond() ? a : b}` binds once; decide inside a stable handler.
- **Inputs**: `value={x()}` only writes when the binding re-runs. Keep typing in a draft signal (`onInput`) and commit on `onChange`/submit.

## Primitives to Reach For

| Primitive                                                          | Use                                                                                     |
| :----------------------------------------------------------------- | :-------------------------------------------------------------------------------------- |
| `createSignal(0)` / `createSignal(() => fetchUser(id()))`          | Plain signal / writable derived value, sync or async; read by calling it                |
| `createMemo(() => fetchX(id()))`                                   | Read-only derived value; a Promise result is pending until it lands                     |
| `createProjection(async () => api.list(), [], { key: "id" })`      | Read-only derived store with keyed reconciliation                                       |
| `createOptimisticStore(() => api.list(), [])`                      | Store whose optimistic writes revert when the transition settles                        |
| `action(function* (x) { write(); yield api.put(x); refresh(d); })` | Mutation with transition coordination; optimistic writes go inside                      |
| `until(() => confirmed(), { timeout })`                            | Promise that resolves when a predicate turns truthy; `yield` it in an action            |
| `isPending(() => d())`                                             | True while a change to `d` is in flight (input changed or `affects()` declared)         |
| `latest(d)`                                                        | Peek at the in-flight value during a transition                                         |
| `refresh(d)`                                                       | Re-ask the source after a server write; quiet unless preceded by `affects(d)`           |
| `<Loading on={id()}>` `<Errored>` `<Reveal>` `<Repeat>` `<For>`    | Async boundary (`on` re-arms it), error boundary, sibling order, range list, keyed list |

## Lint, Diagnostics & Pointers

- **Linter**: Bun 1.5 built-in `bun lint`, configured via `oxlint.config.ts` using `eslint-plugin-solid/configs/v2` (`v2-strict` also available).
- **Full reference**: `node_modules/solid-js/CHEATSHEET.md` (same text as the `solid-2.0-cheatsheet` skill in `node_modules/solid-js/skills/`).
- **Diagnostics**: Dev builds print `[CODE] message` plus an `in <App> › …` owner line and point to `node_modules/solid-js/skills/reactivity-diagnostics/SKILL.md`, one section per code (`STRICT_READ_UNTRACKED`, `REACTIVE_WRITE_IN_OWNED_SCOPE`, `LOADING_ON_OUTSIDE_HOLD`, …). Fix the cause; never suppress a code.
- **Evidence loops**: `node_modules/@solidjs/diagnostics/skills/agent-loops/SKILL.md` (`captureArtifact`). With `@solidjs/vite-plugin`'s `diagnostics` option, the dev server answers `POST /__solid/diagnostics` (`begin`, `active`, `whyDidRun`, `costs`, `end`).
- **Docs**: https://v2.solidjs.com (Solid 2.0 docs; `/llms.txt` and `/llms-full.txt` for agents).
