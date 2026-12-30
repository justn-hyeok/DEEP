# D.E.E.P.

Herdr에서 에이전트, 작업자, 티켓, 결정과 예약을 관리한다. 명령 이름은 `deep`이다.

```sh
deep talk my-bot       # 독립 대화를 시작하거나 이어가기
deep session list    # 대화 ID와 상태 보기
deep board           # 열린 업무와 결정·예약 요약
deep board --html    # 전용 관제 화면을 만들고 로컬 주소 출력
deep status          # 예약 데몬
deep agents          # 봇과 세션
deep tasks           # 알림을 제외한 미완료 업무
deep notices         # 알림
deep task list       # 업무와 알림 모두
deep workers         # 작업자와 로그인 화면 확인
deep audit           # 결정 본문과 실행 로그 점검
deep worker-list     # 작업자
deep needs-you       # 결정 대기
```

`deep`은 TypeScript 실행 파일 `ts/dist/deep`이다.

## 독립 대화와 수신함

`deep talk my-bot`로 터미널에서 대화한다. 기존 봇의 엔진·모델과 폴더를 사용한다. 열린 로컬 대화가 없으면 만들고 하나면 이어간다. 여러 개면 `deep session list`에서 ID를 확인하고 `deep talk ID`로 선택한다. 일반 봇 채팅과 독립 대화의 이력은 따로 관리한다. 로컬 대화에는 `hc`도 예약 데몬도 필요 없다. Codex 또는 Claude Code가 설치돼 있고 해당 엔진에 로그인돼 있어야 한다.

Herdr 사이드바에서 봇에 마우스를 올리면 SQLite 사용 시 독립 대화 목록과 지원하는 봇의 **＋ 독립 대화**가 표시된다. 대화 행이나 **✉ 수신함**을 누르면 열려 있는 대화로 이동하거나 같은 ID로 다시 연다. 메시지는 `/inbox`에서 확인하고 `/read ID`로 읽는다. 창을 닫거나 `/exit`해도 대화와 읽음 상태가 남는다. Herdr의 턴 수는 터미널마다 새로 시작하고 사이드바는 대화 전체의 턴 수를 표시한다.

화면에 없는 Herdr 작업자는 봇 목록에서 현재 공간의 새 탭이나 오른쪽·아래에 배치할 수 있다. 이미 화면에 연결된 작업자는 **여기**로 현재 패널에 잠시 표시한다. 로컬 작업자에는 이 동작이 없다.


| 대화에서 입력 | 동작 |
|---|---|
| `/inbox` | 현재 대화의 메시지 목록. ●는 안 읽은 메시지 |
| `/read 메시지ID` | 본문을 표시하고 읽음 처리 |
| `/send 대상세션ID 내용` | 지정한 세션에 전달. 모델은 자동으로 실행되지 않음 |
| `/reply 메시지ID 내용` | 읽은 메시지의 발신 세션에 답장 |
| `/history` | 대화 이력 표시 |
| `/exit` | 창에서 나가기. 다음에 같은 대화 재개 가능 |

별도 대화 생성은 `deep session new 봇이름`이며 저장된 모델이 없다면 `--model`을 지정한다. `deep session ask ID --text-file -`는 표준 입력 한 건을 처리한다. `deep session send 발신세션ID 수신세션ID --text-file -`와 `deep session reply 세션ID 메시지ID --text-file -`도 표준 입력을 받는다. `deep send --to 봇이름 --chat session:세션ID --type question --body-file -`로도 정확한 수신함을 지정할 수 있다. 사용자가 보낸 질문에 대한 답은 해당 세션의 history에 남는다. 원래 발신 세션을 특정할 수 없으면 다른 창으로 보내지 않는다.

진행 중 응답이 끊기면 pending으로 남는다. `deep session history ID`로 마지막 요청과 외부 작업 결과를 확인한다. 결과가 불확실한 요청을 다시 실행하지 않고 보류만 풀려면 `deep session abandon ID`를 사용한다. 엔진에서 이미 수행한 작업은 취소되지 않는다. `deep session close ID`는 새 입력을 막고 이력과 기존 수신함을 보존한다. 대화 이력은 로컬 평문으로 저장되므로 비밀번호·키·토큰을 입력하지 않는다.

기존 SQLite 장부는 `deep storage migrate`를 한 번 더 실행해 수신함과 세션을 추가한다. `deep storage verify`에서 메시지와 본문 수를 대조한다. 업그레이드 전 구버전 데몬은 종료한다. 구버전 실행 파일은 새 스키마를 읽지 못한다.

## 관제 화면

`deep board --html`로 만든 `$HB_HOME/.deep-board/index.html`은 현재 사용자만 읽을 수 있다. 데몬이 실행 중이면 매 주기마다 새 파일로 교체한다. 기본 목록 상단에서 입력이나 선택 없이 두면 화면이 자동으로 갱신된다. 검색·필터 중에는 새로고침으로 최신 상태를 읽는다. 데몬이 꺼져 있다면 명령을 다시 실행한다. 화면에는 티켓 제목과 담당자가 포함되므로 파일을 공개하지 않는다.

업무와 알림은 나눠 보여 준다. 선행 업무가 미완료면 막힘으로 분류한다. 최근 완료는 업무와 알림을 합쳐 30건까지다. 작업자 배정은 티켓과 일치하는 장부 기록이며 실제 터미널 생존 여부는 `deep workers`에서 확인한다. 데몬 표시는 마지막 신호 기준이다. 미확인 실행은 `pending` 상태의 실행 수다. `deep --json board`는 화면용 데이터만 반환한다.

## 운영과 복구

- `deep tasks`와 `deep notices`는 담당 봇의 bot.json에 `"automationBot": true`가 있고 완료 조건이 정확히 “알림 확인 완료”인 티켓만 알림으로 분류한다. 각 목록에 --all을 붙이면 해당 분류의 완료 기록도 본다. 전체 원장은 `deep task list --all`이다.
- `deep workers`는 터미널의 로그인 안내 문구를 확인해 login-screen을 표시한다. 화면 내용은 출력하지 않는다. `live`는 터미널 상태다. 작업 중단 전 담당자·활성 작업·미확인 메시지·변경 파일을 확인한다.
- `deep audit`는 기본 읽기 전용이다. `deep recovery --backup`은 기존 결정의 누락 사본만 만든다. `deep recovery --restore <전체 결정 ID>`는 사본 검증 후 누락 본문만 복원한다. 최신 TypeScript판에서 생성한 결정은 기본적으로 같은 장치의 별도 폴더에 사본을 둔다. 충돌 시 덮어쓰지 않는다. 장치 전체 유실은 별도 백업이 필요하다.
- 작업자가 보낸 상태와 사용자 결정을 구분한다. 발신 봇이 없는 경우 인식된 에이전트 환경은 agent: 이름으로 기록한다. 환경 표지만으로 본인 인증을 보장할 수 없다. delivered는 터미널 전달 단계이며 실행 완료는 티켓에서 검증한다.
- [독립 구조 설계안](deep-architecture.md)에 저장소 이전과 장애 복구 절차를 정리했다.

## Codex 세션과 결정 기록

이 절은 TypeScript판 `ts/dist/deep`에 적용한다. `deep bot list --json`의 `sessions`는 현재 확인된 Codex·Claude Code 세션 목록이다. `chats.home`은 호환성과 예약 기동을 위해 유지하는 등록 채팅이다. 한 채팅의 종료만으로 봇의 모든 세션이 종료됐다고 판단하지 않는다.

봇 설정 `bot.json`에서 `sessionOnly`가 `true`면 봇끼리 업무나 질문을 보낼 때 세션을 지정한다. 먼저 티켓과 작업자 기록을 읽는다. 직접 확인이 필요하면 `deep bot status <봇>`에서 해당 대화를 확인하고 아래처럼 보낸다.

```sh
deep send --from <보내는봇> --to <받는봇> --chat terminal:<터미널ID> --type handoff --body-file <지시서>
```

- 대상은 등록 탭, 봇 폴더, 전경 Codex 프로세스와 터미널 소유가 확인된 로컬 세션이어야 한다. 대상을 확인할 수 없으면 중지한다. 다른 세션으로 자동 전환하지 않는다.
- 업무 보고는 연결된 티켓에 기록한다. 기존 작업자 이름으로 보내는 지시는 그대로 동작한다. 수신함은 감사 기록을 보관하며 자동화와 사용자의 입력에는 기존 전달 설정이 적용된다.
- 자동화 결과에서 명령 종료 성공은 `ok`, 메시지 전달은 `delivered`, 대기는 `queued`, 보관은 `archived`, 전달 증거가 없으면 `unverified`다. 전달된 뒤 실제로 작업을 마쳤는지는 티켓과 결과 파일을 확인한다.
- 사용자 결정 하나만 기다린다면 `deep task update <티켓> --status waiting --waiting-on gate:<결정ID>`로 연결한다. 마지막 결정이 해결되면 후속 작업을 위해 `todo`로 돌아간다. 다른 대기 조건이 있는 티켓은 자동 전환하지 않는다. 답은 `deep gate show <결정ID>`에서 확인한다.

## 빠른 시작

```sh
(cd ts && bun run build)
mkdir -p ~/.local/bin
ln -s "$PWD/ts/dist/deep" ~/.local/bin/deep
deep bot create my-bot --model sonnet --effort low   # ~/.agents/bots/my-bot/ 생성
deep bot up my-bot                                   # Herdr "Bots" 공간에 탭으로 뜸
deep send --to my-bot --body-file 할일.md            # 메시지 보내기
deep bot list
```

명령 전체: `deep --help`, 묶음별 `deep bot --help` 처럼.

## --json

모든 명령은 `--json`을 받는다(명령 앞이든 뒤든). 그러면 stdout에 JSON 한 줄만 나온다.

- 성공: `{"ok": true, "data": ...}`, 종료 코드 0
- 실패: `{"ok": false, "error": "사람이 읽는 설명"}`, 종료 코드 1 (명령 인자를 잘못 쓰면 2)
- 일부 실패(이름 없이 `bot up`에서 몇 봇만 실패): `{"ok": false, "error": ..., "data": <전체 목록>}`, 종료 코드 1

`data` 모양(사이드바 mod가 읽는 고정 형식):

| 명령 | data |
|---|---|
| `bot list` | 봇 목록. 각 항목은 bot.json 내용(`name`, `agent`, `model`, `effort`, `workdir`, `delivery`, `chats`) + `home`, `unread`, `chats.<이름>.status`. 폴더가 깨진 봇은 `{name, home, error}`만 |
| `bot create` / `bot edit` | bot.json 내용 + `home`, `restart_needed`(켜져 있는 봇의 에이전트·모델·effort·workdir를 바꿔서 `bot restart`가 필요하면 true). `soul_backup`(`--soul`로 바꾼 옛 SOUL.md 사본, 없으면 null). `--from-orca`로 만든 봇은 `from_orca`(Orca 봇 이름), `imported`(가져온 파일), `skipped`(안 가져온 것)도 |
| `bot show` | bot.json 내용 + `home`, `soul`(SOUL.md 글), `memory`(MEMORY.md 글). hc를 부르지 않아 빠르다(켜짐 여부는 `bot list`·`bot status`) |
| `bot rename` | 새 bot.json 내용 + `home`, `renamed_from` |
| `bot up` | (이름 없이 쓰면 모든 봇, 실패한 봇은 `{bot, error}`) 채팅별 `{bot, chat, terminal, already, session_id}`. 새로 켜면 `resumed`(이전 대화를 이어 켰는지), `replaced`(치운 옛 터미널 주소), `launch`(`new session <id>`·`resume <id>`·Codex는 `new`·`resume --last`·agy는 대화 id를 알기 전엔 `new (conversation id recorded on the first prompt)`), `tab`, `shown`(Herdr 창에 탭이 보이는지), `status`, `flushed`(밀려 있다 전달된 메시지 수), `warning`(시작하자마자 막혔거나 꺼졌거나 화면에 모델 오류가 뜨면 설명, 아니면 null)도. 켜든 이미 켜져 있든 `blocked`(아직 질문 화면에 막혀 메시지를 못 받으면 true), `trust_accepted`(DEEP가 폴더 신뢰 질문에 "Yes"로 답했으면 true) |
| `bot down` | 채팅별 `{bot, chat, terminal, session_id, removed}`(`removed`: 실제로 끄고 지운 터미널 주소, 이미 없었으면 빈 목록) |
| `bot restart` | `{down: <bot down>, up: <bot up>}`. 봇이 자기 자신을 재시작하면 `{scheduled: true, runner}` |
| `bot status` | `{name, agent, model, effort, delivery, home, gates, chats: {<채팅>: {terminal, status, session_id, argv, unread, screen}}}`. `argv`는 지금 도는 명령, `screen`은 화면 마지막 줄들(`--lines`, 기본 12). 이름 없이 쓰면 모든 봇의 목록(실패한 봇은 `{name, error}`) |
| `bot remove` | `{name, removed, backup(_trash 안 폴더), stopped, cancelled_gates, unassigned_tasks, disabled_automations}` |
| `bot restore` | bot.json 내용 + `home`, `restored_from`, `disabled_automations`(지울 때 꺼져서 아직 꺼진 자동화) |
| `chat new` | `{bot, chat, session_id, terminal}` / `chat list`: 그 목록 / `chat remove`: `{bot, chat, session_id, removed, disabled_automations}` |
| `send` / `reply` | 메시지 기록(`id`, `ts`, `from`, `to`, `chat`, `type`, `body_file`, `read`, `pushed`, 답이면 `reply_to`, 봇이 보낸 대화면 `from_chat`, 못 보낸 기록이면 `error`, push 봇에게 아직 못 쳤으면 `waiting`(down·blocked·shell·hc-missing·busy·send-failed)과 `hint`(다음에 할 일)). 워커에게 보내면 여기에 `worker`, `terminal`이 붙는다. 자동화 메시지에 `reply`하면 `{automation, run, reply(답 파일), reply_to}` |
| `bot up` | 대화마다 `{bot, chat, terminal, already, flushed, ...}`. 이미 켜져 있어도 밀린 메시지를 보내고 `flushed`·`waiting`을 준다 |
| `check` / `inbox --full` / `thread` | 메시지 목록(`body` 포함). `inbox`는 `body` 없이(`--unread`면 안 읽은 것만). `thread`는 오래된 순 |
| `gate create/resolve/cancel` | 결정 기록(`id`, `ts`, `from`, `to`(inbox 봇 또는 `user`), `title`, `body_file`, `options`, 있으면 `recommended`(1부터), `task`, `status` open·resolved·cancelled, 정해지면 `choice`, `note`, `resolved_by`, `resolved_at`, 물은 봇에게 보낸 답 `reply`(못 보냈으면 `reply_error`)) / `gate list`: 그 목록 / `gate show`: 기록 + `body` |
| `needs-you` | 번호 붙은 목록, 오래된 순: `{n, kind` gate·question`, id, ts, from, to, title, options, task, recommended, age, age_seconds}` / `answer`: gate면 `{kind, ...결정 기록}`, question이면 `{kind, ...보낸 답 메시지}` / `dismiss`: gate면 `{kind, ...취소된 결정 기록}`, question이면 `{kind, id, dismissed, reply 또는 reply_error}` / `repair`: `[{file, moved, to}]` / `bot remove`에 `unassigned_tasks` |
| `task add` | 할 일(`id`, `ts`, `title`, `owner`, `status` todo·doing·blocked·done, `deps`, `note`, `updated`, `project` 폴더 또는 null) / `task list`·`task update`: 각 항목 + `set_status`(저장된 상태), `blocked_by`(안 끝난 선행 할 일). `status`는 선행 할 일이 안 끝났으면 `blocked` |
| `automations add`·`enable`·`disable` | 자동화(`name`, `id`(추가할 때마다 새로), `schedule`(5칸 cron으로 바꾼 것, 시계에 안 맞는 간격은 `every 45m` 그대로, 이벤트면 null), 이벤트면 `event`, `every`(초)와 그 이벤트의 `watch_cmd`·`exit_code`·`path`·`repo`·`bot`·`msg_type`·`msg_from`, `to`, `chat`, `body`, `cmd`, `on`, `timeout`, `enabled`, `created`, `last_slot`; `add`는 `replaced`도) / `list`: 각 항목 + `due`, `next`(다음 시각, 서울; 이벤트면 둘 다 null), `last`(마지막 실행 기록), 깨졌으면 `error`, 이벤트면 `last_poll`, `watch_error`, `seen`(본 키 수) / `show`: list 항목 + `runs`(최근 5개) / `remove`: `{name, removed, stopped_run}`(도는 중이던 명령은 멈추고 그 실행 id) / list 항목마다 `daemon_down`(데몬이 안 돌면 이유, 돌면 null) |
| `automations run`·`history`·`stop` | 실행 기록(`id`, `automation`, `aid`(그 자동화의 `id`), `trigger` schedule·manual·event, 이벤트면 `event`(`type`, `key`, `summary`, `file`), `slot`, `started`, `ended`, `result` running·ok·failed·skipped·missed·lost·stopped, 건너뛰었으면 `busy_run`, `skipped_slots`(같은 실행 때문에 건너뛴 시각 수, 기록은 한 줄), 명령이면 `pid`, `pid_start`, `timeout`(분), `exit_code`, `log`, 메시지면 `message`, 아직 못 쳤으면 `waiting`, 꺼진 봇을 켰으면 `brought_up`, 답이 왔으면 `reply`, `replied`, 실패면 `error`). `history`는 최신 것부터(`--limit`, 기본 20), 이름을 빼면 모든 자동화 기록. `run`이 실패하면 종료 코드 1, `{ok: false, error, data: 실행 기록}` |
| `daemon run --once` | `{ran: [실행 기록], flushed: [{bot, chat, count}]}` / `daemon start`: `{terminal, already}` / `stop`: `{stopped}`(터미널 주소, 없었으면 null) / `status`: `{running, terminal, state, last_tick, stale, automations_down}` / `hook status`에도 `daemon_down` |
| `worker-start` | `{name, terminal, repo, worktree, branch, base, bot, on, ts, status, warning, blocked}` / `worker-list`: 각 항목 + `state`(=`status`, 없으면 `gone`), `dirty`(true·false, 못 읽으면 null), `started`(=`ts`), `age_seconds` / `worker-read`: `{name, terminal, text}` / `worker-stop`: `{name, stopped, worktree_removed, branch_kept}` |
| `hook status` | `{bot, chat, unread, gates, broken_lines, hook_error}`(읽기 실패면 `{bot, error}`) / `hook prompt`: Claude Code 훅 출력(agy는 `--engine agy`일 때 `{injectSteps: [...]}`) 또는 null |

`status`는 한 단어다: `down`(꺼짐), `live`(에이전트가 아닌 프로그램), `startup`(TypeScript DEEP에서 Codex 입력 준비 중), `shell`(에이전트가 사라지고 셸만 남음, `bot up`이 다시 켬), 또는 에이전트 상태 `idle`·`working`·`blocked`·`done`(한 턴을 마치고 기다림).

## 봇 만들고 고치기

```sh
deep bot create 비서 --role "아침 일정 정리"   # id는 biseo, 화면에는 비서
deep bot create my-bot --model opus --effort medium --workdir ~/Dev/my-repo
deep bot defaults                          # 기본 봇 helper, scheduler
deep bot create admin --from-orca admin   # Orca 봇 옮겨 오기
deep bot edit my-bot --model opus --effort high --soul 새영혼.md
deep bot show my-bot                      # 설정, SOUL.md, MEMORY.md
deep bot rename my-bot new-bot
deep bot remove new-bot                   # _trash/로 옮김(지우지 않음)
deep bot restore new-bot                  # 되살림(대화 이어짐)
deep chat new my-bot review; deep chat list my-bot; deep chat remove my-bot review
```

- 봇 이름에 한글이나 대문자, 띄어쓰기가 있으면 그대로 보이는 이름(`displayName`)이 되고, 폴더와 기록에 쓰는 id는 소리 나는 대로 영문으로 만든다. id가 겹치면 `-2`를 붙인다. `--to`, `--owner`처럼 봇을 적는 자리에는 id와 보이는 이름을 모두 쓸 수 있다. `bot restore`만 id로 적는다. 보이는 이름은 `--label`로 바꾼다.
- `--role`은 맡길 일 한 줄이다. bot.json에 저장하고 봇의 AGENTS.md와 사이드바에 보인다. role이 있고 SOUL.md가 아직 처음 그대로면, 새 대화를 켤 때 봇이 먼저 인사하고 두 가지까지 물은 뒤 SOUL.md를 쓴다. role이 없는 봇은 말을 걸 때까지 기다린다.
- `bot defaults`는 `helper`(사람과 대화)와 `scheduler`(자동화 담당, `automationBot`)를 만든다. inbox 봇이나 자동화 봇이 이미 있으면 그 자리는 건너뛴다. 설치 스크립트가 첫 설치 때 한 번 실행하고, 그 뒤에는 이 명령을 직접 실행할 때만 만든다.
- `--from-orca <이름>`은 `~/.orca/bots/<이름>`(`HB_ORCA_BOTS`)에서 SOUL.md, MEMORY.md, memory/ 파일과 에이전트(claude·codex·agy), 모델을 가져온다. Orca 폴더는 읽기만 한다. Orca bot.json에는 모델이 없어서 Claude 봇은 `opus`, 나머지는 그 엔진의 기본값이 된다. 같이 준 옵션이 이긴다. 이미 있는 봇에는 못 쓴다. 가져온 파일과 안 가져온 것(spec-*.md, outbox/ 등)을 보여 준다. workdir는 SOUL.md에 적힌 git 레포가 하나면 그것, 없으면 `~/Dev/<이름>`이 레포일 때 그것으로 잡고, 못 찾으면 `bot edit --workdir`로 넣으라고 알려 준다. SOUL.md·MEMORY.md가 UTF-8이 아니면 거절한다.
- 옮겨 온 SOUL.md에 `orca ...` 명령이 적혀 있으면 봇이 그대로 따라 할 수 있다. 처음 켜기 전에 `bot show`로 보고 `deep ...`로 고친다.
- `bot edit`은 있는 봇만 고친다(`bot create`를 다시 해도 같지만 없으면 새로 만든다). 옵션 없이 쓰면 거절한다. AGENTS.md를 다시 쓴다. `--workdir ""`는 workdir를 뺀다. `--soul`은 빈 파일·UTF-8이 아닌 파일을 거절하고, 옛 SOUL.md를 `_trash/<봇>-SOUL-<시각>.md`로 남긴다.
- 에이전트는 `claude`·`codex`·`agy`. Claude 봇은 `sonnet`·`opus`·`haiku`·`fable`·`claude-*`만 받고, Codex 봇에 Claude 모델을 주면 거절한다. agy 봇은 모델 id(`agy models`)를 받는다. 엔진별 차이는 아래 표.

| 엔진 | 처음 켤 때 | 이어 켤 때 | 모델 | effort | 권한 | 지시 파일 | 전달 | 채팅 |
|---|---|---|---|---|---|---|---|---|
| claude | `claude --session-id <새 id>` | `--resume <id>` | `--model`, 기본 opus | low..max | `--dangerously-skip-permissions` | CLAUDE.md(`@AGENTS.md`) | inbox·push | 여러 개 |
| codex | `codex --no-daemon` | `codex resume <대화 ID>` (TypeScript DEEP) | `-m`, 없으면 Codex 기본 | minimal..xhigh | `--dangerously-bypass-approvals-and-sandbox` | AGENTS.md | push만 | 하나 |
| agy | `agy --dangerously-skip-permissions --effort <e> --settings '{"trustedWorkspaces": [<봇 폴더>]}'` | `--conversation <id>`(첫 프롬프트 때 훅이 적어 둔 id) | `--model`, 없으면 agy 기본 | none..max | `--dangerously-skip-permissions` | AGENTS.md | inbox·push | 하나 |

- agy는 시작할 때 대화 id를 정할 수 없고 `--continue`는 상위 폴더의 다른 대화로 이어질 수 있다. 그래서 봇 폴더의 `.agents/hooks.json`(PreInvocation)이 `deep hook prompt --engine agy`를 불러 첫 프롬프트 때 대화 id를 bot.json에 적고, 다음 `bot up`이 `--conversation <id>`로 잇는다. 첫 프롬프트 전에 다시 켜면 새 대화다. agy는 신뢰하지 않은 폴더에서 "Trust this folder?"를 묻고 그 폴더의 훅도 읽지 않는다. 그래서 DEEP는 `--settings`로 봇 폴더(워커는 워크트리)를 그 세션에만 신뢰시킨다. `~/.gemini`의 설정 파일은 쓰지 않는다.
- inbox는 프롬프트마다 맥락을 넣는 봇 폴더 훅이 있어야 해서 claude와 agy만 된다. Codex는 폴더 훅을 그 폴더가 `~/.codex/config.toml`에서 신뢰됐을 때만 읽는데 DEEP는 그 파일을 고치지 않는다.
- 다른 봇은 사용자 대화 봇(inbox)을 고치거나(`bot edit`·`bot create`) 이름을 바꾸거나 지울 수 없다(`--force`로만).
- `bot rename`은 SOUL.md·MEMORY.md 맨 위의 기본 제목(`# <옛 이름>`)도 새 이름으로 바꾼다.
- `chat remove`는 그 채팅으로 보내던 자동화를 끄고 알려 준다(지우지 않음).
- `bot remove`·`chat remove`는 켜져 있으면 거절한다. `--force`면 끄고 지운다. 다른 봇이 사용자 대화 봇(inbox)을 지우려 해도 거절한다.
- `bot rename`은 꺼진 봇만 된다. 폴더, 세션 id, Claude 대화 기록, 받은 편지함을 옮기고 다른 봇의 편지함·결정·할 일·자동화·워커 기록에 있는 옛 이름도 바꾼다. Codex 봇은 새 이름에서 새 대화로 시작한다. agy 봇은 세션 id가 폴더와 상관없어 그대로 잇는다.
- `chat remove`는 `home`은 지우지 않는다.

## 봇 켜고 끄기


TypeScript DEEP는 Codex가 시작 중이거나 훅 검토를 기다리면 메시지를 보류한다. 검토 화면은 `blocked`로 표시한다. 준비가 끝나면 `deep bot up <이름>`이나 데몬이 대기 중인 메시지를 전달한다. 훅을 자동으로 신뢰하지 않는다.


```sh
deep bot up my-bot        # 켜기. 이미 켜져 있으면 "already up"만 찍고 끝
deep bot status my-bot    # 상태, 세션 id, 안 읽은 수, 화면 마지막 줄
deep bot restart my-bot   # 껐다 켜기. 같은 대화를 이어서 켬
deep bot down my-bot      # 끄기. 대화(세션)는 남음
deep bot up               # 이름 없이: 모든 봇 켜기(재부팅 뒤)
deep bot status           # 이름 없이: 모든 봇 상태
```

- `down`·`restart`는 봇이 일하는 중(`working`)이면 거절한다. `--wait 60`은 그 턴이 끝나길 60초까지 기다리고, `--force`는 그냥 끈다. 다른 봇이 사용자 대화 봇(inbox)을 끄려 해도 거절한다(`--force`로만).
- 봇이 자기 자신에게 `deep bot restart`를 하면, 따로 뜬 hc 터미널(`hb-rs-<봇>`)이 지금 턴이 끝나길 기다렸다가 재시작한다.
- 터미널 주소는 bot.json을 그대로 믿지 않는다. 그 주소의 라벨(`hb.bot`, `hb.chat`)이 맞을 때만 쓰고, 아니면 라벨로 찾는다. 그래서 bot.json이 틀려도 다른 터미널에 글을 치거나 끄지 않는다.

- 봇은 `hc run --keep --bg --cwd <봇 폴더>`로 뜨는 터미널 `hb-<봇>`(다른 채팅은 `hb-<봇>-<채팅>`)이다. 라벨 `hb.bot`, `hb.chat`이 붙어 `hc ls --label hb.bot=<봇>`으로 찾는다.
- Claude 봇은 처음엔 `--session-id <새 id>`로, 대화가 한 번이라도 있으면 그다음부터 `--resume <같은 id>`로 켠다. TypeScript DEEP는 Codex 봇의 대표 터미널에 연결된 대화 ID로 복구한다. 기존 봇은 등록된 탭과 터미널의 복구 정보가 일치해야 한다. 이전 대화를 특정할 수 없으면 실행을 중단하고 메시지를 보류한다. agy는 위 표.
- 탭은 Herdr의 "Bots" 공간에 생긴다. 공간이 없으면 `~/.agents/bots` 폴더에 "hb" 셸 탭과 함께 만든다(봇을 지워도 공간이 남도록). 보고 있는 공간·탭은 바뀌지 않는다.
- 모델: Claude 봇 기본 `opus`, Codex·agy 봇 기본은 그 엔진 자체 기본값. 빈 모델, Codex 봇에 Claude 모델(sonnet·opus 등)은 거절한다. 에이전트를 바꾸면서 `--model`을 안 주면 그 에이전트 기본값으로 돌아간다.
- 같은 봇에 `bot up`이 동시에 두 번 와도(데몬과 사이드바) 터미널은 하나, 둘 다 성공(나중 것은 `already up`).
- hc가 없으면 `bot down`·`bot remove`는 실패한다(켜진 봇을 꺼졌다고 하지 않음). bot.json이 깨진 봇도 `bot remove`로 지울 수 있다(라벨 붙은 터미널을 다 끔).
- 폴더 신뢰 질문: `bot up`은 봇 폴더를 Claude 설정에 미리 '신뢰함'으로 적는다. 그래도 질문이 뜨면(다른 Claude가 설정 파일을 덮어쓴 경우) DEEP가 "Yes, I trust this folder"를 직접 고른다. 단, `HB_HOME/<봇>` 안에 DEEP가 만든 봇 폴더이고 화면의 질문이 그 폴더를 가리킬 때만. 그 밖의 질문(로그인 등)이나 남의 폴더면 누르지 않고 `BLOCKED`라고 알린다(`hc read <터미널>`로 확인).
- `bot up`은 몇 번 해도 같다. 기록된 터미널이 끝났거나 없어졌으면 치우고 새로 켜고, bot.json이 터미널을 잃었으면 라벨로 찾아 다시 붙는다. 에이전트가 사라지고 셸만 남은 터미널(hc 코어 재시작 뒤)은 `shell`로 보이고, 메시지를 그 셸에 치지 않으며, `bot up`이 바꿔 켠다.

## 메시지

```sh
deep send --to my-bot --type question --body-file 질문.md   # 종류: handoff(기본)·question·status·reply
deep check --bot my-bot          # 안 읽은 것 보여 주고 읽음 표시(두 번째는 빈 목록)
deep inbox my-bot --unread       # 안 읽은 것만, 읽음 표시는 안 함(봇 안에서는 이름 생략 가능)
deep reply <id> --body-file 답.md   # 보낸 봇의 그 대화(chat)로 reply_to=<id>로 감
echo 짧은 글 | deep send --to my-bot --body-file -   # - 는 stdin에서 읽음
deep thread <id>                 # 그 메시지와 이어진 답 전부, 오래된 순
```

- 본문은 `<봇>/messages/<id>.md` 파일로 남는다. push 봇에게는 `<hb id=… from=… type=…>` 태그로 감싸서 친다(답이면 `reply_to=…`도). 본문은 바이트 그대로 hc에 인자 하나로 넘어가고, 셸을 거치지 않는다.
- `--body`에 백틱이나 `$(`가 있으면 거절한다(보내는 쪽 셸이 이미 실행했을 수 있어서). 그런 글은 파일에 써서 `--body-file`로.
- push 봇이 꺼져 있거나 막혀 있으면 메시지는 안 읽음으로 남고, 다음 `bot up`(또는 데몬이 돌 때) 한 번만 전달되고 읽음이 된다. 밀린 메시지는 한 번에 붙여 넣는다(400KB씩). 여러 DEEP가 동시에 보내도 한 번씩만 간다. `deep send`는 왜 기다리는지(꺼짐·막힘 등)와 할 일(`deep bot up <봇>`)을 알려 준다. 이미 켜진 봇에 `bot up`을 해도 밀린 것을 보낸다.
- 전송 중에는 메시지에 `sending` 표시가 붙는다. 터미널이 받았는지 확인하기 전에 DEEP가 종료되면 자동 재전송을 보류한다. `deep inbox <봇> --unread --full`과 터미널을 대조한다. `deep check --bot <봇> --force`는 대기 중인 다른 메시지도 읽음 처리하므로 전체 확인 후에만 사용한다.
- 사용자가 `deep check --bot <push 봇>`을 하면 거절한다(읽음 처리하면 봇에게 안 감). 정말 가져가려면 `--force`. `--type reply`는 `--reply-to`가 있어야 한다. `-`로 시작하는 글은 `--body=-x`처럼 쓴다.
- 본문은 UTF-8 글이어야 하고 200KB까지다. NUL 바이트가 있거나 더 크면 보내기 전에 거절한다(파일 경로를 보내기). 그 전에 쌓인 못 보내는 메시지는 `error`를 붙여 읽음 처리하고 건너뛴다.
- 본문 안의 `<hb`·`</hb`는 `&lt;hb`로 바꿔 친다(저장본은 그대로). 본문으로 가짜 태그를 만들 수 없다.
- 다른 봇의 메시지는 `check`로 가져갈 수 없다(`inbox --full`로 보기만). 없는 `--reply-to`는 거절한다.
- 워커에게 보낸 메시지도 `_workers/<이름>/inbox.jsonl`에 남아 `thread`·`reply`에 나온다. 워커 터미널이 없으면 실패하고 아무것도 남지 않는다. 워커 안에서 `deep inbox`·`deep check`로 받은 것을 다시 볼 수 있다. `worker-stop --remove-worktree`는 그 기록을 `_trash/worker-<이름>-<시각>/`로 옮긴다(같은 이름 새 워커는 빈 기록으로 시작).

## 사용자 대화 봇(inbox)

사용자와 이야기하는 봇은 `--delivery inbox`로 만든다. 이 봇의 터미널에는 아무것도 치지 않는다.

- 메시지와 본문은 SQLite에 함께 기록하고 `inbox.jsonl`과 `messages/`에 사본을 둔다. 결정은 SQLite 모드에서 DB와 `_gates.jsonl` 사본에 기록한다. 사용자가 다음 프롬프트를 보낼 때 `deep hook prompt`(Claude는 봇 폴더 `.claude/settings.json`의 UserPromptSubmit 훅, agy는 `.agents/hooks.json`의 PreInvocation 훅. agy 훅은 모델을 부를 때마다 돌아서 한 턴의 첫 호출(`invocationNum` 0)에만 넣는다)가 그것을 대화 맥락으로 넣고 읽음으로 표시한다. 같은 메시지는 두 번 들어가지 않는다.
- 넣는 것은 요약이다: 결정 먼저, 그다음 메시지 오래된 순으로 머리줄 + 본문 앞 400자 + 본문 파일 경로(`Full text: ...`). 전체는 9000바이트 아래로 맞춘다(Claude Code가 그보다 크면 파일로 빼고 앞 2KB만 보여 주기 때문). 다 안 들어간 것은 읽음 표시 없이 남았다가 다음 프롬프트에 들어간다.
- 본문 파일이 없어진 메시지·결정처럼 망가진 항목은 "body file unreadable" 메모로 넣고 읽음 처리한다. 나머지는 그대로 전달된다.
- 상태줄(`deep hook status`)은 `봇 · ✉ 받은 메시지 N · ⚑ 결정 대기 N`처럼 글자와 기호로 보여 준다. 3초마다 새로 그린다. inbox에 깨진 줄이 있으면 `⚠ inbox 깨진 줄 N`, bot.json 등을 못 읽으면 `⚠ 읽기 실패`, 지난 프롬프트 훅이 실패했으면 `⚠ 훅 오류`가 붙는다(다음에 훅이 잘 돌면 사라짐).
- 훅은 실패해도 프롬프트를 막지 않는다: 종료 코드 0, 출력 없음. Claude Code는 이때 stderr를 버리므로 오류는 `~/.agents/bots/_hook-errors.log`에 남는다. 다른 DEEP가 inbox를 잠그고 있으면 1초만 기다리고 넘어간다(그 메시지는 다음에 다시 들어감). 500줄에서 0.1초 안팎.
- 막는 곳은 한 군데다: DEEP의 `hc()`가 `send`·`keys`·`interrupt`·`put`의 인자 중 하나라도(옵션 뒤에 와도) inbox 봇 터미널(라벨 `hb.bot` 또는 bot.json 기록·이름)이면 거절한다. inbox 봇 터미널에서 띄운 worker는 `--no-notify`로 떠서 hc 알림도 치지 않는다.
- worker 터미널에는 `HB_BOT=<worker 이름>`이 들어가서, `--from` 없이 `deep send`를 해도 보낸 이가 `user`로 찍히지 않는다. `user`는 봇·worker 밖에서 돌린 `deep send`(대개 사용자, 아니면 스크립트)라는 뜻이다.
- 봇 폴더의 `.claude/settings.json`(훅·상태줄), `AGENTS.md`, `CLAUDE.md`, agy 봇의 `.agents/hooks.json`은 `bot create`·`bot up` 때마다 새로 쓴다. 직접 고친 것은 사라지니, 개인 설정은 `.claude/settings.local.json`에 둔다.
- 메시지를 읽는 쪽은 하나여야 한다. 다른 봇이 `deep check --bot <inbox 봇>`을 하면 거절된다. 봇 폴더에서 Claude 세션을 하나 더 켜면 그쪽이 안 읽은 메시지를 가져가서 봇 대화에는 들어가지 않는다(`deep inbox <봇> --full`로는 언제든 다시 볼 수 있음).
- 다른 봇은 inbox 봇을 push로 못 바꾸고, 켜져 있는 inbox 봇도 push로 못 바꾼다(`--force`로만). 봇 안에서는 `--from user`로 보낼 수 없다.
- 결정은 채팅마다 따로 한 번씩 들어간다. 메시지 본문은 `> `로 시작하는 줄로 들어가서, 본문이 다른 메시지처럼 보일 수 없다. 긴 제목·선택지는 줄여서 넣는다.

## 결정과 할 일

`deep task recent [--limit N] [--json]`은 완료된 티켓까지 포함해 댓글·상태 변경·질문·답을 최신순으로 보여 준다(기본 10건, 최대 50건). JSON 항목은 `ts`, `task`, `title`, `kind`, `who`, `text`다.

결정(gate)은 Orca의 "Needs you"다. 어느 봇이든(사용자도) 만든다. 사용자 대화 봇(inbox)이 있으면 그 봇의 다음 프롬프트에 한 번 들어가고, 없으면 사용자 몫(`to`가 `user`)으로 `deep needs-you`와 티켓에만 나온다. 어느 쪽이든 답은 물은 봇에게 그 봇의 전달 방식대로 간다(push 봇은 터미널에 입력, inbox 봇은 inbox).

```sh
deep gate create --from my-bot --task <티켓> --title "배포할까?" --option yes --option no --recommended 2 --body-file 이유.md
deep needs-you              # 1. (gate, 3m) my-bot: 배포할까? [yes | no (recommended)]  g1124042108-f512a6
deep answer 1 yes           # 1번을 yes로 정함 → my-bot에게 reply 메시지가 감 (id로도 됨)
deep gate show <id>         # 본문·누가 언제 정했는지
deep gate list --all        # 정한 것도
deep dismiss 2              # 2번을 그냥 내림(결정은 취소, 질문은 넘김) → 물은 봇에게 알림이 감
deep gate cancel <id> --from my-bot   # 물은 봇이 스스로 거둠
```

- `needs-you`에는 열린 결정과, 봇이 inbox 봇에게 보낸 아직 답 없는 질문(`--type question`)이 나온다. 질문에 `deep answer 2 답` 하면 그 봇에게 reply로 간다.
- 번호는 매번 새로 매긴다(오래된 순). 처리하고 나면 번호가 당겨지니, 헷갈리면 번호 대신 id를 쓴다.
- 정하기·내리기는 사용자와 사용자 대화 봇만 할 수 있다. 다른 봇은 남의 결정·질문을 못 건드리고, 물은 봇은 `deep gate cancel`로 거두기만 한다.
- 이미 정한 결정을 다시 정하면 실패한다(종료 코드 1).
- 사용자 대화 봇 채팅에서는 "1 yes"처럼 번호로 답하면 된다. 봇은 훅이 번호마다 붙여 준 id로 `deep answer <id> yes --from <봇>`을 돌린다(번호가 당겨져도 엉뚱한 항목이 정해지지 않게).
- 물은 봇은 자기 결정을 정할 수 없다(사용자 몫). `--to`는 inbox 봇만 받는다. 빼면 inbox 봇이 있을 때 그 봇, 없으면 사용자.
- `--recommended N`은 추천 선택지 번호(1부터, `--option` 순서). 기록·`--json`에 `recommended`(정수, 없으면 키 없음; `needs-you`에서는 `null`)로 남고, `gate show`·`needs-you`는 그 선택지 뒤에 `(recommended)`를 붙인다.
- 선택지 없는 결정은 자유 답이다. 사용자가 쓴 글이 그대로 `choice`가 되어 물은 봇에게 간다.
- 제목·선택지·답·메모에는 백틱과 `$(`를 못 쓴다. 제목과 선택지는 한 줄 200자 이내, 선택지는 겹치면 안 된다. 긴 글은 `--body-file`. 할 일 제목·메모도 한 줄(같은 규칙).
- 봇을 지우면 그 봇의 끝나지 않은 할 일은 담당자가 비워진다.
- 상태 파일에 깨진 줄이 있으면 명령마다 한 번 경고한다. `deep repair`가 깨진 줄을 `<파일>.broken`으로 옮긴다.
- 봇을 지우면 그 봇이 묻거나 받은 결정은 취소되고, 그 봇의 질문은 목록에서 빠진다.

```sh
deep task add "로그인 고치기" --owner my-bot
deep task add "배포" --dep <앞 할 일 id>    # 앞 할 일이 done이 될 때까지 blocked로 보임
deep task update <id> --status doing       # todo·doing·blocked·done, --owner, --note, --title, --dep(바꿈, --dep= 비움)
deep task list                             # 안 끝난 것. --all, --owner, --status blocked, --project <폴더>
deep task add "카피 고치기" --project ~/Dev/site  # 프로젝트 = Herdr 스페이스의 git 루트(없으면 폴더), 절대 경로. 안 주면 비어 있음
deep task update <id> --project <폴더>     # --project= 비움
```

- `--owner`는 봇, worker, `user` 중 하나. id는 앞부분만 써도 된다(하나로 정해질 때).

## 워커

```sh
echo "ok.txt를 만들고 보고해" > /tmp/task.md
# TypeScript판. 아래 두 값은 실제 담당 봇과 그 봇 소유의 전체 티켓 ID로 지정한다.
deep worker-start --from "$BOT" --ticket "$TICKET" --repo ~/Dev/my-repo --name fix-login --task-file /tmp/task.md --agent codex --model gpt-6.2-sol
deep worker-list            # 이름, 상태, clean/dirty, 나이, 브랜치, 레포
deep worker-read fix-login  # 화면 보기
deep worker-stop fix-login  # 워크트리와 브랜치 유지
```

### TypeScript판 티켓 연결

- `--ticket`은 담당 봇의 todo 또는 doing 티켓 전체 ID를 받는다. 열린 결정이나 미완료 의존성이 있으면 시작하지 않는다. 터미널이 뜨면 worker와 terminal 링크를 추가하고 doing으로 바꾼다. 인자 생략 시 기존 동작을 유지한다.
- 해당 작업자 환경에서 `deep task comment "$TICKET" --worker-state review --text-file "$REPORT"`로 검토를 요청한다. 두 변수는 실제 티켓 ID와 근거 파일 경로로 바꾼다. 막혔으면 review 대신 blocked와 사유를 쓴다. 첨부는 별도 댓글로 남긴다. 일반 댓글이나 status 메시지의 문구로 상태를 추측하지 않는다.
- 같은 티켓에 연결한 실행이 남아 있으면 doing을 유지한다. 마지막 실행까지 끝나면 차단 보고가 있으면 blocked, 그 밖에는 waiting이다. 담당자가 완료 조건을 확인한 후 done으로 바꾼다. 담당자나 상태를 수동 변경하면 이전 실행의 상태 갱신은 무효가 된다.
- worker-stop과 데몬은 종료를 확인한 실행만 반영한다. 데몬을 쓰지 않을 때는 `deep worker-list --reconcile`로 명시적으로 반영한다. 기본 목록 조회는 읽기 전용이다. 연결 전 과거 작업자와 조회 불가 터미널은 유지한다. 기록 반영은 터미널 종료나 파일 삭제를 실행하지 않는다.

- `--agent claude|codex|agy`(기본 claude). 작업 글이 첫 프롬프트다: claude·codex는 마지막 인자, agy는 `--prompt-interactive`. `--model`을 안 주면 claude는 `opus`, 나머지는 엔진 기본값. 권한·모델 규칙은 봇과 같다.
- 워크트리는 `<레포>/.claude/worktrees/<이름>`, 브랜치는 `<이름>`이고 시작한 곳(`--base`, 기본은 지금 브랜치)에서 갈라진다. 같은 이름 브랜치가 이미 있으면 거절한다.
- TypeScript판은 레포 루트와 기기가 일치하는 Space에 워커마다 새 탭을 배정한다. 일치하는 공간이 없으면 포커스를 유지하며 공간을 하나 만든다. 같은 경로의 공간이 여러 개거나 Herdr 앱이 연결되지 않은 경우에는 배치를 보류하고 `deep worker-read <이름>`으로 확인할 수 있다. 배치된 워커의 `--json` 결과에는 Herdr의 `space`와 `tab` ID가 포함된다.
- 워커는 부른 봇이 종료되어도 계속 실행된다.
- 워커는 끝나면 보고를 `$HB_HOME/_workers/<이름>/report.md`에 쓰고 `deep send --to <부른 봇> --type status --body-file <그 파일>`로 보낸다. 보고는 부른 봇의 inbox에 들어간다.
- 봇 밖(그냥 셸)에서 띄우면 사용자 대화 봇(inbox 봇)이 부른 봇이 된다. inbox 봇이 없거나 여럿이면 `--from <봇>`을 달라고 한다.
- 워크트리 폴더 `.claude/worktrees/`는 레포의 `.git/info/exclude`에 넣어 메인 체크아웃 `git status`에 안 보이게 한다.
- 한 봇이 동시에 띄울 수 있는 워커는 2개다. 바꾸려면 `$HB_HOME/_config.json`에 `{"max_workers_per_bot": 3}`.
- 여러 맥을 `hc machine`으로 이어 쓰면 다른 맥이 이 맥을 부르는 이름을 `$HB_HOME/_config.json`에 `{"machine": "office"}`처럼 적는다. 그래야 다른 맥의 Agents에서도 워커가 맡긴 대화 아래에 보인다.
- 한도는 봇마다 따로다(전체 합계 한도는 없다). 워커는 워커를 띄울 수 없다. 동시에 여러 번 띄워도 한도는 지켜진다.
- 이름이 같은 워커 기록이 다른 레포에 남아 있으면 거절한다. 먼저 `worker-stop <이름> --remove-worktree`.
- 터미널이 못 떴으면(hc run 실패) 워크트리와 기록은 남는다(`worker-list`에 `gone`, terminal은 null). 같은 이름으로 다시 띄우거나 `worker-stop --remove-worktree`로 지운다.
- `worker-stop`만 하면 터미널만 끄고 워크트리·브랜치·기록은 남는다(`worker-list`에 `gone`). 나중에 `worker-stop <이름> --remove-worktree`로 지운다.
- `worker-stop --remove-worktree`는 커밋 안 한 변경이 있거나 base에 없는 커밋이 있으면 아무것도 멈추지 않고 거절한다. 버려도 되면 `--force`(워크트리와 브랜치를 지움, `--remove-worktree`와 같이만). 지울 때 `~/.claude.json`의 그 워크트리 신뢰 기록도 뺀다.
- `worker-read --lines N`은 화면 마지막 N줄이다(아래쪽 입력칸·상태줄은 뺀다). 멈춘 워커에게 `worker-read`·`send`를 하면 멈췄다고 알려 주고 다시 띄우는 명령을 보여 준다.
- Claude 워커는 Claude 자체 기록을 남긴다: `~/.claude.json`의 projects에 원래 레포 경로, `~/.claude/projects/` 아래 워크트리 이름의 대화 기록 폴더. DEEP는 이것들을 지우지 않는다(실제 레포에선 해가 없다).

### 봇 분할 창 넘기기 (TypeScript)

Codex 봇 분할 창의 **분리**를 누르면 Bots의 해당 봇 아래에 기록이 남는다. 원본이나 대상은 직접 눌러야 열린다. 기존 담당자가 여럿이면 각 위치와 티켓을 함께 표시한다. 같은 프로젝트의 공간이 여러 개면 공간 ID를 선택한다. 작업 중이면 원본의 해당 차례가 끝날 때까지 보류한다.

- 새 실행에는 그 봇이 맡은 진행 중 티켓 하나가 필요하다. `terminal:<원본 주소>`를 연결하고 `--project`에 로컬 Git 루트를 지정한다. 제목에는 남은 일, `--done-means`에는 완료 기준을 한 줄씩 쓴다. 각 200자까지다. 대화, 비밀, 승인 문구를 넣지 않는다.
- 라벨이 없어도 같은 기기의 터미널 생성 시각·프로세스와 실제 담당 연결을 확인하면 기존 작업자를 표시한다. 새 인계는 대화 확인이 필요하다. 원본 봇이 이미 끝낸 일과 커밋, 남은 일, 외부 결과 대기 여부를 확인한 뒤 마지막 동작으로 `deep split ready <티켓>`을 실행하고 그 일을 멈춘다. 사용자가 명령을 입력할 필요는 없다. 준비 기록이 없으면 대화·빈 입력·대상 티켓이 확인된 경우에만 원본에 준비를 한 번 요청한다. 대화가 불명확하면 원본을 유지한다. 사용자 클릭과 해당 차례의 종료가 모두 확인되어야 한다. 새 작업자에게는 검토한 두 필드, 기준 커밋과 완료한 선행 티켓 번호만 제공한다.
- `deep split list --json`은 완료 티켓의 출처도 보여 준다. 기록은 `$HB_HOME/_splits.json`에 저장한다. 새 작업자는 `$HB_HOME/_workers/<이름>/tree`에서 인수 검사만 먼저 한다. 원본과 작업 폴더, 대상 탭, 담당 티켓이 일치해야 `split:<기록 ID>`와 `worker:<이름>`을 연결하고 별도 Codex를 실행한다. 티켓 소유자는 원래 봇 그대로다.
- 라벨 없는 원본은 열린 Codex 기록 또는 준비 시점에 검증한 전경 프로세스의 자식 관계와 CODEX_THREAD_ID를 해당 차례에 한해 사용한다. resume 인자만으로는 실행할 수 없다. 초안 잠금 기능은 없다. 화면에서 빈 입력란을 확인하지 못하거나 상태가 바뀌면 인계를 중단한다. Git이 보고한 수정·스테이징·미추적 파일을 복사하지 않는다. 추가 권한이나 외부 작업은 별도 승인 대상이다. 원본 프로세스, 대화 기록과 입력 초안은 그대로 남는다.
- **확인 필요**가 뜨면 `deep split list --json`과 `hc ls --all --label hb.split=<기록 ID>`에서 같은 대상을 찾는다. 응답 유실 시 새 실행을 만들지 않는다. 원본을 자동 재개하거나 외부 작업을 반복하지 않는다.


## 자동화와 데몬

정해진 시각에 봇에게 메시지를 보내거나 명령을 돌린다. 시각은 모두 서울 시간(Asia/Seoul)이다.

```sh
deep automations add standup --schedule "weekdays 09:00" --to my-bot --body-file 스탠드업.md
deep automations add backup --schedule "0 3 * * *" --cmd "rsync -a ~/notes /Volumes/backup/"
deep daemon start                    # hc 터미널 hb-daemon 하나가 모든 자동화를 돌림
deep automations list                # 다음 시각, 마지막 결과
deep automations history standup     # 지난 실행, 최신 것부터
deep automations run standup         # 지금 한 번(기다렸다 결과를 보여 줌)
deep automations stop backup         # 도는 중인 실행 멈추기(stopped)
deep automations disable standup     # 잠시 끄기 / enable 다시 켜기
deep daemon status                   # 도는지, 마지막으로 돈 시각
deep daemon stop
```

- 일정: `hourly`, `daily HH:MM`, `weekdays HH:MM`(월~금), `every 15m`·`every 45m`·`every 2h`(1분~168시간), `@daily`·`@hourly`·`@weekly`·`@monthly`, 또는 5칸 cron(`분 시 일 월 요일`, 숫자·`*`·`-`·`,`·`/`, `mon-fri`·`jan` 같은 이름도 됨. 요일 0과 7은 일요일). 대소문자는 가리지 않는다. 60을 나누는 분(`15m`)과 24를 나누는 시간(`6h`)은 시계에 맞춰(:00, :15 …) 돌고, 그 밖의 간격(`45m`, `90m`)은 2026-01-01 00:00부터 그 간격마다 돈다. 일과 요일을 둘 다 정하면 둘 중 하나만 맞아도 돈다(cron 규칙).
- 같은 이름으로 다시 `add`하면 막힌다. 바꾸려면 `--force`.
- 한 시각(slot)에 한 번만 돈다. 데몬이 1분 안에 두 번 돌아도, 데몬이 둘이어도 한 번이다. 맥이 잠들어 시각을 놓쳤으면 1시간 안에 깨면 한 번 돌고, 그보다 늦으면 돌지 않고 `missed` 기록만 남긴다(마지막 놓친 시각 하나). 추가하거나 다시 켜기 전 시각은 돌지 않는다.
- 앞 실행이 아직 도는 중이면 그 시각은 `skipped`로 남긴다. 명령은 `--timeout`분(기본 60)이 지나면 멈추고 `failed`(`timed out`)가 된다. 데몬이 꺼지면서 끊긴 명령은 `lost`가 된다(재부팅으로 pid가 다른 프로세스에 쓰여도 시작 시각으로 가려낸다).
- 명령은 봇 폴더(`~/.agents/bots`)에서 `sh -c`로 돌고(PATH에 `deep`가 들어 있어 `deep send ...`를 바로 쓸 수 있다), 종료 코드가 0이 아니면 `failed`와 `exit_code`가 남는다. 출력은 `_runs/<id>.log`. `--on <머신>`이면 `hc run --on`으로 그 머신에서 돈다(`hc machine ls`에 있는 이름만, `--cmd`에만). 하나가 실패해도 데몬은 계속 돈다.
- 실행 기록은 SQLite 모드에서 DB와 `_runs.jsonl` 사본에 남는다. 2MB를 넘으면 최근 5000개와 pending·running 상태를 보존한다. 자동화를 지워도 기록은 남는다. 깨진 줄이나 깨진 `_automations.json`은 `deep repair`가 `.broken`으로 옮긴다.
- 자동화 메시지에 봇이 `deep reply <id>`로 답하면 그 답은 그 실행 기록에 붙는다(`_runs/<id>.reply.md`, `automations show`에 보임).
- 데몬은 20초마다 돌며(`deep daemon start --tick 5`처럼 바꿀 수 있다), 꺼져 있거나 막혀 있던 push 봇에게 밀린 메시지도 보낸다. `daemon start`를 두 번 해도 하나만 뜬다(`already running`). launchd는 쓰지 않는다. 재부팅 뒤에는 `deep daemon start`를 다시 한다.
- 켜 둔 자동화가 있는데 데몬이 안 돌면 오케스트레이터 상태줄에 `⚠ 데몬 꺼짐`이 뜨고, 다음 프롬프트에 한 번 알려 주고, `automations list`·`daemon status`도 알려 준다.
- 꺼진 push 봇에게 가는 자동화 메시지는 그 봇을 켜고(`bot up`) 보낸다. 켜지 못하면 그 실행은 `failed`(메시지는 inbox에 남음).
- 명령이 도는 중에 데몬을 멈추거나 다시 켜도 명령은 끝까지 돌고, 다음 데몬이 그 종료 코드를 기록한다. 도는 중인 자동화를 `remove`하면 그 명령도 멈춘다.
- 봇을 `bot remove`하면 그 봇에게 보내는 자동화와 그 봇을 지켜보는 `bot.message` 자동화는 꺼진다. 꺼진 목록은 결과(`disabled_automations`)에 나온다(`automations add <이름> --force`로 다시 추가).

## 이벤트 자동화

시각 대신 일이 생기면 돈다. `--schedule` 자리에 `--on-event`를 쓰고, 나머지(`--to`+본문 또는 `--cmd`)는 같다. 같은 데몬이 돌린다.

```sh
deep automations add ci --on-event github.ci_failed --repo owner/name --to my-bot --body-file CI고쳐.md --json
deep automations add pr --on-event github.pr_opened --repo owner/name --to my-bot --body "새 PR 봐 줘"
deep automations add site --on-event watch.command --watch-cmd "curl -sf -m 20 -o /dev/null https://example.org || exit 1" --exit-code 1 --to my-bot --body "사이트 응답 없음"
deep automations add notes --on-event watch.file --path "~/notes/**/*.md" --to my-bot --body "노트 바뀜"
deep automations add ask --on-event bot.message --bot my-bot --type question --from other-bot --to my-bot --body "질문 왔으니 답해 줘"
```

| 이벤트 | 필요한 것 | 언제 | 기본 간격 |
|---|---|---|---|
| `watch.command` | `--watch-cmd` (`--exit-code N`) | 출력이 바뀔 때. `--exit-code`면 종료 코드가 N이 될 때(N인 동안은 한 번, 추가할 때 이미 N이면 바로) | 60초 |
| `watch.file` | `--path` (glob, `**` 됨, 2000개까지) | 파일 수정 시각·크기가 바뀌거나 생기거나 없어질 때 | 데몬 tick마다 |
| `github.pr_opened` · `pr_updated` · `review_requested` · `ci_failed` · `issue_opened` | `--repo owner/name` | 새 PR / 열린 PR에 새 커밋 / 내게 리뷰 요청 / 실패한 Actions 실행 / 새 이슈 | 5분(1분보다 짧게는 안 됨) |
| `bot.message` | `--bot` (`--type`, `--from`) | 그 봇이 조건에 맞는 메시지를 받을 때 | 데몬 tick마다 |

- 한 이벤트는 한 번만 돈다. 이미 본 것은 `_seen.json`에 남아서 데몬을 다시 켜도 또 돌지 않는다(실패한 실행 id, PR 번호 같은 키).
- 처음 읽은 상태는 기준점이다. 추가하거나 다시 켤 때 이미 있던 PR·실패·파일·출력으로는 돌지 않고, 그 뒤에 생긴 것부터 돈다. `bot.message`는 추가한 뒤 온 메시지부터. `--exit-code`만 예외로, 추가할 때 이미 그 코드면 바로 한 번 돈다.
- `pr_opened`·`issue_opened`는 지금까지 본 가장 큰 번호보다 큰 것만 새것으로 본다. 목록(최근 30개)에서 하나가 빠져 오래된 것이 밀려 들어와도 돌지 않는다.
- `ci_failed`는 처음 보는 실패 실행마다 한 번 돈다. 번호 순서와 상관없다(빠른 lint가 먼저 실패하고 느린 테스트가 나중에 실패해도 둘 다 돈다). 기준점 때 목록(최근 20개)이 꽉 차 있었으면 그중 가장 오래된 것보다 먼저 만들어진 실행은 밀려 들어와도 돌지 않는다.
- 이벤트 내용은 `_events/<id>.json`에 쓰이고(14일 지나면 지움), 메시지 끝에 `[deep event 종류] 요약`과 `payload: 경로`가 붙는다. `--cmd`는 `$HB_EVENT`, `$HB_EVENT_FILE`로 받는다. 실행 기록의 `trigger`는 `event`, `event`에 `{type, key, summary, file}`.
- 간격은 `--every 30s`·`5m`·`1h`로 바꾼다. 한 번에 많이 생기면 한 번에 10개까지(`--cmd`는 1개) 돌고 나머지는 다음 차례에 돈다. `watch.command`는 60초 안에 끝나야 하고, 도는 동안 데몬의 다른 일은 기다린다. 명령은 `$HB_HOME`에서 돈다(상대 경로 대신 절대 경로). 명령이 없어 종료 코드 126·127이 나오면 기준점이 아니라 `watch error`다. `--watch-cmd`에도 백틱과 `$(`는 못 쓴다. 필요하면 스크립트 파일에 넣고 `--watch-cmd 'sh /경로/스크립트.sh'`로 준다. 빈 명령은 안 되고, `--exit-code`는 0~255, `--every`는 7일(168h)까지다.
- `--path`는 절대 경로로 저장된다. 아무것도 안 맞고 그 폴더도 없으면 추가할 때 막고, 나중에 폴더가 없어지거나 2000개를 넘으면 `watch error`다.
- GitHub은 이 맥의 `gh`로 읽기만 한다(`pr list/view/checks`, `run list/view`, `issue list/view`, `api` GET). 쓰는 명령은 DEEP가 막는다. `gh`가 실패하면(로그아웃, 네트워크) `automations list`에 `watch error`로 보이고, 오류가 새로 생길 때마다 `history`에 `failed` 실행이 하나 남는다.
- PR·이슈·실행 제목은 바깥 사람이 쓴 글이다. 이 글이 권한 확인 없이 도는 봇의 프롬프트에 들어가니, 공개 레포에는 `github.*`를 걸지 않는다.
- `bot.message`는 자동화가 보낸 메시지(`automation:*`)에는 반응하지 않는다. 두 자동화가 서로를 부르며 끝없이 도는 것을 막기 위해서다. 받고 싶으면 `--from automation:<이름>`으로 그 자동화를 적는다(자기 것은 그래도 안 됨).
- `--from`은 보낸 쪽이 적은 이름이다. `deep send --from <아무 이름>`으로 누구나 적을 수 있으니 믿을 수 있는 확인으로 쓰지 않는다.
- 이벤트 자동화를 `automations run`으로 돌리면 이벤트 없이 본문만 가고, 메시지 끝에 `[deep manual run]`이 붙는다.
- 같은 이름으로 다시 만든 자동화의 `list`·`history`에는 그 자동화의 실행만 보인다(지운 것의 기록은 지운 뒤 `history <이름>`으로).

## 알아 둘 것

- `bot up`은 Claude가 봇 폴더를 묻지 않도록 `~/.claude.json`에 그 폴더를 신뢰한다고 적는다. Codex·agy 봇의 신뢰 기록은 각자의 전역 설정 파일에 있어 DEEP가 건드리지 않으니, 처음 한 번 막히면 `warning`이 나온다.
- push 봇이 꺼져 있거나 막혀 있을 때 온 메시지는 쌓였다가, `bot up` 뒤나 데몬(`deep daemon`)이 돌 때 봇이 준비되면 전달된다.
- TypeScript DEEP에서 `--delivery off`인 봇은 메시지를 알림 없이 보관한다. 다시 `push`나 `inbox`로 바꾸면 그때까지 안 읽은 메시지도 보관 처리하고 개수를 알려 준다. 터미널에 뒤늦게 입력하지 않으며 `deep inbox <봇>`에서 볼 수 있다.
- `bot create`를 다시 하면 준 옵션만 바뀐다. 켜져 있는 봇은 `bot restart`를 해야 새 설정이 들어간다(그렇다고 알려 줌).
- `bot remove`는 봇 폴더와 Claude 대화 기록(`~/.claude/projects/<봇 폴더 경로>`)을 `_trash/<봇>-<시각>/`으로 옮기고(지우지 않음), `~/.claude.json`의 신뢰 기록을 뺀다. 되살리려면 `deep bot restore <봇>`(가장 최근 것, 또는 `_trash` 안 폴더 이름)을 쓴다. 대화 기록도 제자리로 돌아가 `bot up`이 이어서 켠다. 지울 때 꺼진 자동화는 꺼진 채로 두고 알려 준다. 완전히 잊으려면 그 폴더를 지운다. Codex 대화 기록(`~/.codex/sessions`)은 그대로 둔다.
- 봇은 권한을 묻지 않고 돈다: Claude·agy는 `--dangerously-skip-permissions`, Codex는 `--dangerously-bypass-approvals-and-sandbox`(Orca의 전체 액세스와 같음). 끄는 옵션은 없다.
- Codex·agy 봇은 채팅이 하나뿐이다(`deep chat new` 거절). Codex의 등록 채팅은 하나이며 TypeScript판은 같은 탭의 검증된 개별 세션도 찾는다. agy 대화 ID를 적는 폴더 훅은 채팅을 구별하지 못한다.
- hc가 없으면 `bot up` 등은 분명한 오류를 내고, `bot list`·`bot status`는 경고와 함께 모두 `down`으로 보여 준다.
- 봇 이름 `user`, `cron`, `daemon`, `auto-*`는 쓸 수 없다.

## 테스트

```sh
bun install --frozen-lockfile
bun run verify
```

테스트는 임시 `HB_HOME`과 가짜 hc(`tests/stub_hc.js`)만 쓴다. 진짜 `~/.agents/bots`나 진짜 hc는 건드리지 않는다.
가짜 hc는 진짜 `hc run --help`에 없는 옵션을 받으면 실패한다.

환경 변수: `HB_HOME`(봇 폴더, 기본 `~/.agents/bots`), `HB_HC`, `HB_HERDR_APP`, `HB_CLAUDE_PROJECTS`, `HB_CLAUDE_JSON`(신뢰 기록 파일), `HB_UP_WAIT`(`bot up`이 기다리는 초, 기본 20), `HB_NOW`(테스트용 가짜 시계, ISO 시각).

## 공용 장부

`deep storage status`로 저장 방식과 개수를 확인한다. 이전·검증·원복 절차와 파일 범위는 [D.E.E.P. 설계](deep-architecture.md)를 참고한다. SQLite 모드에서 JSON 사본은 직접 고치지 않는다.

## 실행 환경

`deep runtime`에서 지원 엔진을 확인한다. 기본은 Herdr다. `HB_RUNTIME=local deep runtime`은 독립 실행 모드를 보여 준다. [로컬 작업자와 예약 데몬 사용법](deep-architecture.md#실행-환경-선택)을 참고한다.
