# Herdr에 연결하기

1. 레포 루트에서 `bun run build`와 `bun run stage:mods --check`를 실행한다. 마지막 줄에 이번 번들 폴더가 표시된다. 기존 Herdr 설정은 변경하지 않는다.
2. 번들 안의 세 폴더를 Herdr의 mods 폴더에 같은 이름으로 배치한다. 기본 위치는 `~/.config/herdr-app/mods`다. 같은 이름이 있다면 먼저 기존 폴더를 별도 위치에 백업한다.
3. 설치한 xforce-side 폴더에 config.json을 만든다. 아래 경로는 실제 절대 경로로 바꾼다. Herdr 앱에서 deep을 PATH로 찾을 수 있다면 hb_bin에 deep만 적어도 된다.
4. 쓰는 레이아웃에서 봇 영역과 Agents 영역에 아래 블록을 배치한다. 패널 제어는 레이아웃의 tools와 sidebar 식별자를 사용하는 선택 기능이다.

```json
{
  "home": "/path/to/bots",
  "hb_bin": "/path/to/DEEP/ts/dist/deep",
  "localHost": "laptop"
}
```

home은 CLI의 HB_HOME과 일치해야 한다. Codex 하위 세션을 보려면 해당 기기에도 Bun과 t3-agents가 필요하다. 원격 구성에서는 machine에 Herdr가 아는 호스트 별칭을 적는다.

config.json에 더 넣을 수 있는 값:

| 키 | 뜻 |
| --- | --- |
| localHost, hostNames | Agents에 보일 기기 이름. localHost는 이 맥, hostNames는 `{"server": "빌드 서버"}`처럼 다른 기기 |
| discoveryHosts | 하위 에이전트까지 찾아볼 다른 기기 별칭 목록 |
| self | 봇이 있는 맥에서 이 맥을 부르는 이름. machine을 적은 맥에서만 쓴다 |
| colors | 봇별 색. 적지 않으면 이름에 따라 정해진다. `{"my-bot": ["#FF3838", "#FF8080"]}`처럼 띠와 글자 색을 적는다 |
| botTabs | 다른 기기에 사는 봇을 보여 줄 로컬 탭 이름. `{"my-bot": "탭 이름"}` |

D.E.E.P. 옆 `+`를 누르면 봇을 만드는 창이 가운데에 뜬다. 봇 위에 마우스를 올려 나온 목록의 `✎` 줄을 누르면 같은 창에서 고치거나 지운다. 사진은 그 맥의 `xforce-side/avatars/<id>.png`에 복사된다.

예약과 알림만 맡는 봇은 해당 bot.json에 `"automationBot": true`를 적으면 목록 맨 아래에 고정된다.

```json
[
  { "type": "block", "content": { "mod": "xforce-side", "props": { "only": "bots" } } },
  { "type": "block", "content": { "mod": "t3-agents", "props": { "projects": true } } }
]
```

제거 시 추가한 블록을 먼저 빼고 설치한 세 폴더를 백업본으로 복원한다. 개인 설정과 아바타는 번들에 포함하지 않는다.
