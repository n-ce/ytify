import { createEffect } from "solid-js";
import type { JSX } from "@solidjs/web";
import { t } from "@stores";

type Selector = {
  label: TranslationKeys | string;
  id: string;
  onChange: (e: { target: HTMLSelectElement }) => void;
  value: string;
  children: JSX.Element;
};

export function Selector(props: Selector) {
  let target!: HTMLSelectElement;

  // Apply value after <option> children are mounted and whenever props.value updates
  // (setting value directly on <select> before children exist can snap back to option 0).
  createEffect(
    () => props.value,
    (val) => {
      if (target && target.value !== val) {
        target.value = val;
      }
    },
  );

  return (
    <span>
      <label for={props.id}>{t(props.label as TranslationKeys)}</label>
      <select id={props.id} onChange={props.onChange} ref={target}>
        {props.children}
      </select>
    </span>
  );
}
