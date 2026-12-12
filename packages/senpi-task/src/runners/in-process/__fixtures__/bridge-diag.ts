import { Server } from "node:http"

import { loadSenpiBarrel } from "../../../lazy/senpi-barrel"

// #16604 diagnostic, logging only: on win32 the codemode bridge stops listening before the child is
// idle. Every line goes to stderr as `DIAG +<ms> ...`, relative to the moment waitForIdle() starts.

let origin = performance.now()
const write = (line: string): void => {
  process.stderr.write(`DIAG +${Math.round(performance.now() - origin)} ${line}\n`)
}

export function markIdleOrigin(): void {
  origin = performance.now()
  write("waitForIdle start")
}

export const diag = write

function codemodeFrames(stack: string | undefined): string {
  return (stack ?? "")
    .split("\n")
    .slice(2)
    .map((frame) => frame.trim())
    .filter((frame) => frame.includes("senpi-codemode") || frame.includes("senpi"))
    .map((frame) => decodeURIComponent(frame).replace(/\(.*node_modules\//, "("))
    .slice(0, 12)
    .join(" <- ")
}

export async function armBridgeDiag(): Promise<void> {
  const { ExtensionRunner } = await loadSenpiBarrel()
  const emit = ExtensionRunner.prototype.emit
  ExtensionRunner.prototype.emit = function (this: InstanceType<typeof ExtensionRunner>, ...args: Parameters<typeof emit>) {
    const event: unknown = args[0]
    const type = typeof event === "object" && event !== null && "type" in event ? String(event.type) : "?"
    if (type.startsWith("session_")) {
      const reason = typeof event === "object" && event !== null && "reason" in event ? String(event.reason) : "-"
      write(`extension emit ${type} reason=${reason}`)
    }
    return Reflect.apply(emit, this, args)
  } as typeof emit

  const close = Server.prototype.close
  Server.prototype.close = function (this: Server, ...args: unknown[]) {
    write(`server.close() port=${portOf(this)} listening=${this.listening} via ${codemodeFrames(new Error().stack)}`)
    return Reflect.apply(close, this, args)
  } as typeof close

  const listen = Server.prototype.listen
  Server.prototype.listen = function (this: Server, ...args: unknown[]) {
    const server = this
    server.once("listening", () => {
      write(`server listening port=${portOf(server)}`)
      let last = server.listening
      const poll = setInterval(() => {
        if (server.listening === last) return
        last = server.listening
        write(`server.listening -> ${last} port=${portOf(server)}`)
      }, 5)
      poll.unref()
    })
    server.on("close", () => write(`server 'close' event port=${portOf(server)}`))
    server.on("error", (error: Error & { code?: string }) =>
      write(`server 'error' event code=${error.code ?? "-"} message=${error.message}`),
    )
    return Reflect.apply(listen, this, args)
  } as typeof listen
}

function portOf(server: Server): string {
  const address = server.address()
  return address === null || typeof address === "string" ? String(address) : String(address.port)
}
