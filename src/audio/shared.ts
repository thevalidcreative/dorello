/** Whether audio can be shared between threads. Some WebKit builds report isolation but offer no shared memory. */
export const canShare = globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer !== 'undefined'
