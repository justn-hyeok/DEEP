# DEEP

터미널에서 AI 에이전트에게 작업을 맡기고, 진행 중인 워커와 사람이 결정할 일을 한곳에서 확인한다. CLI만 쓰거나 Herdr에 봇 목록과 워커 트리를 붙여 쓸 수 있다. 계속 개선 중이다.

## 설치

Apple Silicon 맥과 Linux x64에서 쓴다.

```sh
curl -fsSL https://raw.githubusercontent.com/justn-hyeok/DEEP/main/install.sh | sh
deep --version
deep update          # 새 버전 설치
```

`~/.local/bin/deep`에 설치하고 직전 실행 파일은 `deep.old`로 남긴다. 다른 폴더에 두려면 `sh` 앞에 `DEEP_INSTALL_DIR=<폴더>`를 붙인다. Herdr가 없는 기기에 처음 설치하면 단독 실행으로 설정한다. 나중에 Herdr를 쓰려면 `~/.agents/bots/_config.json`의 `runtime`을 `herdr`로 바꾼다. 삭제할 때는 `deep daemon stop` 뒤 두 파일을 지운다. 봇 데이터는 `~/.agents/bots`에 남는다.

`deep update`는 v0.3.0부터 쓸 수 있다. 그 전 버전은 설치 명령을 다시 실행한다. Herdr 모드는 따로 업데이트한다.

## 소스에서 실행

Bun 1.4.4로 검증했다. 아래 명령은 레포 루트에서 실행한다.

```sh
bun install --frozen-lockfile
bun run build
./ts/dist/deep --help
HB_RUNTIME=local ./ts/dist/deep runtime
```

셸에서 바로 쓰려면 현재 터미널에서 `export PATH="$PWD/ts/dist:$PATH"`를 실행한다. 다른 버전의 실행 파일을 덮어쓰지 않는다. 터미널을 닫으면 이전 PATH로 돌아간다.

처음 설치하면 봇 둘이 생긴다. `helper`(도우미)는 사람과 대화하고 `scheduler`(예약)는 예약한 일을 돌린다. 둘 다 `deep bot remove`로 지울 수 있고, 지운 봇은 저절로 다시 생기지 않는다. 다시 만들려면 `deep bot defaults`를 실행한다. 소스에서 Herdr 없이 실행할 때는 `deep storage migrate`를 먼저 한 번 실행한다.

나머지 봇은 직접 만든다. 이름은 한글도 된다. `--role`에 맡길 일을 적으면 봇이 처음 켜질 때 인사하고 모자란 것만 묻는다. 기본 데이터 경로는 `~/.agents/bots`다. 별도 경로를 쓰려면 첫 실행 전에 `HB_HOME`을 지정한다.

```sh
deep talk 도우미
deep bot create 비서 --role "아침마다 일정을 정리해 알려 준다"
deep bot edit 비서 --label "일정 비서"
deep bot remove "일정 비서"   # 되살리기: deep bot restore biseo
deep session list
deep board           # 봇, 업무, 결정 대기
deep board --html    # 브라우저에서 볼 화면
```

Herdr 탭을 열려면 Herdr와 hc가 필요하다. 봇 실행은 엔진의 작업 폴더 신뢰 설정을 바꿀 수 있다. 예약 명령은 사용자 권한으로 실행된다. [명령과 운영 안내](docs/commands.md)에서 설정과 삭제 절차를 확인한다.

## 모노레포

| 경로 | 역할 |
| --- | --- |
| ts | CLI, SQLite 장부, 세션, 워커, 예약 데몬 |
| mods/xforce-side | 봇 메뉴, 대화 목록, 수신함, 결정 대기 |
| mods/t3-agents | 에이전트 트리, 실행 기기, Codex 하위 세션 |
| mods/syuen-control | 작업자 패널 선택과 폭 복원 |
| tests | 가짜 hc와 사이드바 벤치마크 |
| scripts | Herdr 배치용 파일 생성 |

[아키텍처와 복구](docs/deep-architecture.md) · [Herdr 연결](docs/herdr.md)

```sh
bun run verify             # 타입, CLI, 모드 검사 및 번들 생성
bun run test:mods          # UI 로직만 검사
bun run stage:mods --check # Herdr가 설치된 Mac에서 실제 모드 로딩 검사
```

빌드 결과는 ts/dist와 dist 아래에만 만든다. CLI 사용을 중단할 때는 예약 데몬과 작업자를 먼저 확인하고 PATH 등록을 해제한다. 레포를 지워도 봇 데이터와 엔진 설정은 남는다.

## 출처

Agents 모드는 Herdr Agents 0.1.10에서 파생되어 워커 표시와 세션 연결을 추가했다. [Herdr의 Apache 2.0 라이선스](licenses/Herdr.txt)와 [Lucide 아이콘 라이선스](licenses/Lucide.txt)를 포함한다.

### Agents 자동 발견과 종료

Herdr의 `t3-agents` 모드는 10초마다 각 기기에서 Bun으로 프로세스 관계와 Claude 하위 에이전트 기록의 마지막 64 KiB를 읽는다. Codex는 기존 스레드 관계를 함께 쓴다. 각 기기에 같은 모드를 설치하고 `xforce-side/config.json`의 `discoveryHosts`에 신뢰하는 Herdr 원격 별칭을 추가한다. 연결된 터미널이 있는 기기만 조회한다. SSH 화살표는 실행 중인 SSH 연결을 나타내며 원격 작업 완료를 보증하지 않는다.

자동 발견 항목은 읽기 전용이다. 분리된 실행은 `~/.agents/run/detached`의 PID와 시작 시각이 일치할 때만 표시한다. 부모를 검증하지 못하면 별도로 표시한다. 명령 원문, 프롬프트, 터미널 출력은 발견 목록에 포함하지 않는다.

데몬은 새로 시작한 로컬 Herdr 티켓 워커만 자동 종료 대상으로 삼는다. 워커가 검토를 요청하고 마지막 상태 보고 끝에 별도 줄로 `[DEEP:COMPLETE]`를 넣어야 한다. 이 표시는 모든 하위 작업과 원격 작업까지 끝났다는 워커의 확인이다. 담당자 수신함에서 보고가 읽음 처리되고 티켓이 완료된 뒤, 같은 실행과 턴이 5분간 종료 조건을 유지하면 Codex에 `/quit`, Claude에 `/exit`를 한 번 요청한다. Herdr의 `--if idle` 조건이 최종 전송을 제어한다.

승인 대기, 읽지 않은 지시, 하위 프로세스(MCP 포함), 연결된 자식 워커가 있으면 보류한다. Codex 실행 파일과 같은 디렉터리의 `codex-code-mode-host` 하나만 남았고 그 아래 자식이 없을 때는 종료를 허용한다. 실행 경로를 확인할 수 없으면 보류한다. 원격 워커, 일반 대화, 분할 세션, 내부 에이전트, agy에는 명령을 보내지 않는다. 요청 기록은 DEEP 홈의 `_worker-retirement.json`에 남는다. 요청 성공은 실제 종료와 다르며, 응답이 불분명해도 강제 종료하거나 재전송하지 않는다.
