/** Read-only ownership transfer over a map that its producer will no longer mutate. */
export class ImmutableMapView<TKey, TValue> implements ReadonlyMap<TKey, TValue> {
  readonly #source: ReadonlyMap<TKey, TValue>;

  constructor(source: ReadonlyMap<TKey, TValue>) {
    this.#source = source;
    Object.freeze(this);
  }

  get size(): number {
    return this.#source.size;
  }

  get(key: TKey): TValue | undefined {
    return this.#source.get(key);
  }

  has(key: TKey): boolean {
    return this.#source.has(key);
  }

  forEach(
    callbackfn: (value: TValue, key: TKey, map: ReadonlyMap<TKey, TValue>) => void,
    thisArg?: unknown,
  ): void {
    for (const [key, value] of this.#source) {
      callbackfn.call(thisArg, value, key, this);
    }
  }

  entries(): MapIterator<[TKey, TValue]> {
    return this.#source.entries();
  }

  keys(): MapIterator<TKey> {
    return this.#source.keys();
  }

  values(): MapIterator<TValue> {
    return this.#source.values();
  }

  [Symbol.iterator](): MapIterator<[TKey, TValue]> {
    return this.entries();
  }
}
