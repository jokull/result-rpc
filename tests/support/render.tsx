/**
 * A minimal react-dom harness for tests: mount into a container on the
 * happy-dom document (see `dom.mjs`), read the markup back,
 * and fire the few DOM events the example apps need. Callers wrap `render`,
 * `update` and `unmount` in `act`, exactly as they would any React update.
 */
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";

export { act } from "react";

export interface Rendered {
  readonly container: HTMLElement;
  /** Current markup of the mounted tree. */
  html(): string;
  update(node: ReactNode): void;
  unmount(): void;
}

export const render = (node: ReactNode): Rendered => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  root.render(node);
  return {
    container,
    html: () => container.innerHTML,
    update: (next) => root.render(next),
    unmount: () => {
      root.unmount();
      container.remove();
    },
  };
};

const one = <T extends Element>(scope: ParentNode, selector: string): T => {
  const found = scope.querySelectorAll<T>(selector);
  if (found.length !== 1) {
    throw new Error(`Expected one ${selector}, found ${found.length}`);
  }
  return found[0]!;
};

/** The single element matching `selector`; throws on zero or several. */
export const find = <T extends Element = HTMLElement>(rendered: Rendered, selector: string): T =>
  one<T>(rendered.container, selector);

/** Sets a form control's value the way a user would, so React's onChange fires. */
export const change = (
  element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  value: string,
): void => {
  const prototype = Object.getPrototypeOf(element) as object;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (setter) setter.call(element, value);
  else element.value = value;
  element.dispatchEvent(
    new Event(element.tagName === "SELECT" ? "change" : "input", { bubbles: true }),
  );
};

export const submit = (form: HTMLFormElement): void => {
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
};

export const click = (element: HTMLElement): void => {
  element.click();
};
