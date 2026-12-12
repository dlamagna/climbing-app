import { type Dispatch, type SetStateAction, useState } from "react";
import { loadView, saveView } from "./viewState";

// Like useState, but the value survives leaving the page and coming back (#141).
export function usePageState<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => loadView(key, undefined as T | undefined) ?? (typeof initial === "function" ? (initial as () => T)() : initial));
  const set: Dispatch<SetStateAction<T>> = (next) =>
    setValue((prev) => {
      const v = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
      saveView(key, v);
      return v;
    });
  return [value, set];
}
