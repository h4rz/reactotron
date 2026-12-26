import { createClient } from "../src/reactotron-core-client"

/**
 * `isReady` is only set inside the getClientId promise callback. React Native
 * clients configured with an AsyncStorage handler resolve that asynchronously,
 * so the socket is open but `isReady` is still false in between. Anything sent
 * in that window - including the client.intro itself - is queued and triggers
 * a reconnect, which reopens and races again: a self-sustaining loop.
 */
function buildSocket() {
  return {
    readyState: 1,
    send: jest.fn(),
    close: jest.fn(),
    onopen: null as any,
    onclose: null as any,
    onerror: null as any,
    onmessage: null as any,
  }
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

test("is ready as soon as the socket opens, before getClientId settles", () => {
  const gate = deferred<string>()
  const socket = buildSocket()
  const client = createClient({
    createSocket: () => socket as any,
    getClientId: () => gate.promise,
  })

  client.connect()
  socket.onopen()

  // getClientId has NOT resolved yet - an open socket must still be usable
  expect((client as any).isReady).toBe(true)
})

test("does not queue commands sent while getClientId is pending", () => {
  const gate = deferred<string>()
  const socket = buildSocket()
  const client = createClient({
    createSocket: () => socket as any,
    getClientId: () => gate.promise,
  })

  client.connect()
  socket.onopen()

  client.send("log" as any, { level: "info", message: "during handshake" } as any, false)

  // the socket is open, so this goes out rather than piling into the queue
  expect((client as any).sendQueue.length).toBe(0)
})

test("does not schedule a reconnect while the socket is open", () => {
  const gate = deferred<string>()
  const socket = buildSocket()
  const client = createClient({
    createSocket: () => socket as any,
    reconnect: true,
    reconnectDelay: 10,
    getClientId: () => gate.promise,
  })

  client.connect()
  socket.onopen()

  client.send("log" as any, { level: "info", message: "during handshake" } as any, false)

  // a healthy open socket must never trigger the reconnect path
  expect((client as any).reconnectTimer).toBeNull()
})

test("flushes the queue through the socket that is actually open", async () => {
  const sockets: any[] = []
  const client = createClient({
    createSocket: () => {
      const s = buildSocket()
      sockets.push(s)
      return s as any
    },
    getClientId: async () => "id",
  })

  client.connect()
  sockets[0].onopen()
  await Promise.resolve()
  await Promise.resolve()

  // the intro reached the live socket
  expect(sockets[0].send).toHaveBeenCalled()
})

test("a reconnect timer does not replace a socket that opened in the meantime", () => {
  jest.useFakeTimers()
  try {
    const sockets: any[] = []
    const client = createClient({
      createSocket: () => {
        const socket = { ...buildSocket(), readyState: 0 }
        sockets.push(socket)
        return socket as any
      },
      reconnect: true,
      reconnectDelay: 10,
      getClientId: () => deferred<string>().promise,
    })

    client.connect()
    // sent while connecting: queued, and a reconnect is scheduled
    client.send("log" as any, { level: "info", message: "while connecting" } as any, false)
    expect((client as any).reconnectTimer).not.toBeNull()

    sockets[0].readyState = 1
    sockets[0].onopen()
    jest.advanceTimersByTime(10)

    // the open socket stays; no second one is created
    expect(sockets).toHaveLength(1)
  } finally {
    jest.useRealTimers()
  }
})

test("a replaced socket closing or failing does not silence the current one", () => {
  const sockets: any[] = []
  const client = createClient({
    createSocket: () => {
      const socket = buildSocket()
      sockets.push(socket)
      return socket as any
    },
    getClientId: () => deferred<string>().promise,
  })

  // connect() called twice, e.g. when Fast Refresh re-runs the config
  client.connect()
  sockets[0].onopen()
  client.connect()
  sockets[1].onopen()

  // the server drops the older socket because both share a client id
  sockets[0].onerror(new Error("replaced"))
  sockets[0].onclose()
  client.send("log" as any, { level: "info", message: "still here" } as any, false)

  expect((client as any).isReady).toBe(true)
  expect((client as any).reconnectTimer).toBeNull()
  expect(sockets[1].send).toHaveBeenCalledTimes(1)
})
