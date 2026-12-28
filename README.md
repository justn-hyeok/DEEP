# DEEP

터미널에서 AI 에이전트에게 작업을 맡기고, 진행 중인 워커와 사람이 결정할 일을 한곳에서 확인한다. CLI만 쓰거나 Herdr에 봇 목록과 워커 트리를 붙여 쓸 수 있다. 계속 개선 중이다.

## 첫 실행

Bun 1.4.4로 검증했다. 아래 명령은 레포 루트에서 실행한다.

```sh
bun install --frozen-lockfile
bun run build
./ts/dist/deep --help
HB_RUNTIME=local ./ts/dist/deep runtime
```

셸에서 바로 쓰려면 현재 터미널에서 `export PATH="$PWD/ts/dist:$PATH"`를 실행한다. 다른 버전의 실행 파일을 덮어쓰지 않는다. 터미널을 닫으면 이전 PATH로 돌아간다.

Codex에 로그인한 뒤 새 봇과 독립 대화를 열 수 있다. 기본 데이터 경로는 `~/.agents/bots`다. 별도 경로를 쓰려면 첫 실행 전에 `HB_HOME`을 지정한다.

```sh
deep bot create my-bot --agent codex
deep talk my-bot
deep session list
deep board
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
