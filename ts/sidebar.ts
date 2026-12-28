import { cmd_bot_list } from './bots'
import { cmd_auto_list } from './automations'
import { needs_you } from './gates'
import { cmd_split_list } from './split'
import { cmd_task_list, cmd_task_recent } from './tasks'
import { HbError, JSON_OUT } from './core'

// Keep terminal probes and split reconciliation outside any shared ledger lock.
export function cmd_ui_batch() {
  if (!JSON_OUT) throw new HbError('ui-batch requires --json')
  const bots = cmd_bot_list({sub:'list'})
  const needs = needs_you()
  const autos = cmd_auto_list({sub:'list'})
  const tasks = cmd_task_list({sub:'list',owner:null,status:null,all:false,project:null,kind:null})
  let recent: ReturnType<typeof cmd_task_recent>, transfers: ReturnType<typeof cmd_split_list> | null
  try { recent = cmd_task_recent({sub:'recent',limit:50}) } catch { recent = [] }
  try { transfers = cmd_split_list() } catch { transfers = null }
  return {bots, needs, autos, tasks, recent, transfers}
}
