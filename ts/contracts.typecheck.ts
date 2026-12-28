// Compile-only regressions. A permissive field type makes the corresponding directive fail.
import type { Args } from './cli-types'
import type { Row } from './core'
import type { Gate, Message, Worker } from './records'
import type { Task } from './tasks'
import type { Session } from './session-store'

declare const raw: Row
declare const worker: Worker
declare const gate: Gate
declare const session: Session
declare const task: Task
declare const command: Args<'cmd_worker_start'>

// @ts-expect-error Unchecked JSON must be narrowed before use.
raw.owner.toUpperCase()
// @ts-expect-error Launch records can exist before a terminal does.
worker.terminal.toUpperCase()
// @ts-expect-error A gate body must never be sent through the message reader.
export const mail: Message = gate
// @ts-expect-error Local conversations only support two engines.
session.agent = 'agy'
// @ts-expect-error A worker outcome is not a ticket status.
task.status = 'review'
// @ts-expect-error A delivery option does not belong to worker-start.
command.delivery = 'off'
