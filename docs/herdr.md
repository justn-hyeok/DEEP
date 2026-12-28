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

home은 CLI의 HB_HOME과 일치해야 한다. Codex 하위 세션을 보려면 해당 기기에도 Bun과 t3-agents가 필요하다. 원격 구성에서는 machine에 Herdr가 아는 호스트 별칭을 적는다. 기존 분할 기능 일부는 rapi 봇과 home 별칭을 가정하고, 알림 분류는 avistar를 사용한다.

```json
[
  { "type": "block", "content": { "mod": "xforce-side", "props": { "only": "bots" } } },
  { "type": "block", "content": { "mod": "t3-agents", "props": { "projects": true } } }
]
```

제거 시 추가한 블록을 먼저 빼고 설치한 세 폴더를 백업본으로 복원한다. 개인 설정과 아바타는 번들에 포함하지 않는다.
