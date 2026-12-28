// One controlled/uncontrolled state cell for every form control in the kit.
// Controlled mode follows `value` and reports changes; uncontrolled mode owns
// `defaultValue` internally. A controlled → uncontrolled transition resets the
// internal cell to the current `defaultValue` instead of reviving stale state.

import { useCallback, useEffect, useRef, useState } from 'react'

export interface ControllableStateOptions<T> {
  /** Controlled value. Omit (undefined) for uncontrolled usage. */
  value?: T
  /** Initial value in uncontrolled mode; also the reset value when switching from controlled to uncontrolled. */
  defaultValue: T
  /** Called with the resolved next value whenever a change is requested. */
  onChange?: (value: T) => void
}

export function useControllableState<T>({
  value,
  defaultValue,
  onChange,
}: ControllableStateOptions<T>): readonly [T, (next: T | ((prev: T) => T)) => void] {
  const isControlled = value !== undefined
  const [internal, setInternal] = useState<T>(defaultValue)
  const isControlledRef = useRef(isControlled)
  const valueRef = useRef<T | undefined>(value)
  const defaultValueRef = useRef(defaultValue)
  const internalRef = useRef(internal)
  const wasControlledRef = useRef(isControlled)
  const onChangeRef = useRef(onChange)
  isControlledRef.current = isControlled
  valueRef.current = value
  defaultValueRef.current = defaultValue
  internalRef.current = internal
  onChangeRef.current = onChange

  useEffect(() => {
    if (wasControlledRef.current && !isControlled) {
      internalRef.current = defaultValueRef.current
      setInternal(defaultValueRef.current)
    }
    wasControlledRef.current = isControlled
  }, [isControlled])

  // During the render that flips controlled → uncontrolled, show the reset
  // value immediately instead of the stale internal state for one frame.
  const transitioning = wasControlledRef.current && !isControlled
  const current = isControlled
    ? (value as T)
    : transitioning
      ? defaultValueRef.current
      : internal

  const read = useCallback((): T => {
    if (isControlledRef.current) return valueRef.current as T
    if (wasControlledRef.current) return defaultValueRef.current
    return internalRef.current
  }, [])

  const setValue = useCallback((next: T | ((prev: T) => T)): void => {
    const prev = read()
    const resolved = typeof next === 'function' ? (next as (p: T) => T)(prev) : next
    if (!isControlledRef.current) {
      internalRef.current = resolved
      setInternal(resolved)
    }
    onChangeRef.current?.(resolved)
  }, [read])

  return [current, setValue] as const
}
