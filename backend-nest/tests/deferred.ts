/** Управляемая пауза для тестов, включая Node 20 без Promise.withResolvers. */
export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
