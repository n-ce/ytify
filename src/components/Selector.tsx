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
  return (
    <span>
      <label for={props.id}>{t(props.label as TranslationKeys)}</label>
      <select
        id={props.id}
        onChange={props.onChange}
        ref={target}
        value={props.value}
      >
        {props.children}
      </select>
    </span>
  );
}
