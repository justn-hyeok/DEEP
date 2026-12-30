#!/bin/sh
# Installs or updates the deep CLI from a GitHub release:
#   curl -fsSL https://raw.githubusercontent.com/justn-hyeok/DEEP/main/install.sh | sh
# DEEP_INSTALL_DIR (default ~/.local/bin) and DEEP_VERSION (default: latest) change where and what.
set -eu
repo=${DEEP_REPO_URL:-https://github.com/justn-hyeok/DEEP}
dir=${DEEP_INSTALL_DIR:-$HOME/.local/bin}
fail() { printf 'deep: %s\n' "$1" >&2; exit 1; }

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) file=deep-macos-arm64 ;;
  Linux-x86_64) file=deep-linux-x64 ;;
  *) fail "이 기기용 파일이 없습니다: $(uname -s) $(uname -m) (Apple Silicon 맥과 Linux x64만 지원)" ;;
esac
command -v curl >/dev/null || fail 'curl이 필요합니다'
if command -v sha256sum >/dev/null; then sum='sha256sum'; else sum='shasum -a 256'; fi

tag=${DEEP_VERSION:-}
if [ -z "$tag" ]; then
  tag=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$repo/releases/latest") || fail '최신 버전을 확인하지 못했습니다'
  tag=${tag##*/}
fi
case "$tag" in v[0-9]*) ;; *) fail "버전을 확인하지 못했습니다: $tag" ;; esac

# Never replace something else that happens to be called deep.
if [ -e "$dir/deep" ] || [ -L "$dir/deep" ]; then
  [ -f "$dir/deep" ] && "$dir/deep" --help 2>/dev/null | grep -q 'D\.E\.E\.P\.' ||
    fail "$dir/deep 은 다른 프로그램입니다. DEEP_INSTALL_DIR로 다른 폴더를 지정하세요"
fi

mkdir -p "$dir"
# Inside the target folder, so the last step is one atomic rename.
tmp=$(mktemp -d "$dir/.deep-install.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
printf 'deep %s 내려받는 중\n' "$tag"
for f in "$file.gz" SHA256SUMS; do
  curl -fsSL --retry 2 -o "$tmp/$f" "$repo/releases/download/$tag/$f" || fail "내려받지 못했습니다: $f"
done
want=$(awk -v f="$file.gz" '$2 == f { print $1 }' "$tmp/SHA256SUMS")
got=$($sum "$tmp/$file.gz" | awk '{ print $1 }')
[ -n "$want" ] && [ "$want" = "$got" ] || fail '파일이 손상됐습니다. 설치하지 않았습니다'
gunzip "$tmp/$file.gz"
chmod 755 "$tmp/$file"
"$tmp/$file" --help >/dev/null 2>&1 || fail '내려받은 파일이 이 기기에서 실행되지 않습니다. 설치하지 않았습니다'
if [ -f "$dir/deep" ]; then cp -p "$dir/deep" "$tmp/old" && mv -f "$tmp/old" "$dir/deep.old"; fi
mv -f "$tmp/$file" "$dir/deep"
printf '설치 완료: %s\n' "$dir/deep"

# A first install without Herdr runs on its own. An existing home is never changed.
home=${HB_HOME:-$HOME/.agents/bots}
first= local=; [ -e "$home" ] || first=1
if [ -n "$first" ] && ! command -v "${HB_HC:-hc}" >/dev/null; then
  mkdir -p "$home"
  printf '{"runtime": "local"}\n' > "$home/_config.json"
  local=1
  printf 'Herdr가 없어 단독 실행으로 설정했습니다 (%s)\n' "$home/_config.json"
fi
if [ -n "$first" ]; then
  # Conversations outside Herdr need the SQLite store.
  [ -z "$local" ] || "$dir/deep" storage migrate >/dev/null || printf '저장소 준비가 끝나지 않았습니다. deep storage migrate를 실행하세요\n'
  if "$dir/deep" bot defaults; then printf '기본 봇을 만들었습니다. 지우려면: deep bot remove <이름>\n'
  else printf '기본 봇은 아직 없습니다. 엔진(claude, codex, agy)을 설치한 뒤 deep bot defaults를 실행하세요\n'; fi
fi
case ":$PATH:" in
  *":$dir:"*) ;;
  *) printf '셸 설정에 추가하세요: export PATH="%s:$PATH"\n' "$dir" ;;
esac
[ ! -f "$home/_daemon.json" ] || printf '실행 중인 데몬은 다시 시작해야 새 버전을 씁니다: deep daemon stop && deep daemon start\n'
