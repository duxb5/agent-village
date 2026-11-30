# 도로롱 캐릭터 시트 폴더 (`assets/sprites/dororong/`)

처음 실행할 때는 이 폴더의 기본 도로롱 시트(`spritesheet_motions.png`)가 자동으로 사용됩니다.

## 빠른 시작: 스타터팩 (`example.zip`)
- 같은 폴더의 **`example.zip`**을 **바로 이 폴더(`assets/sprites/dororong/`)에 그대로 압축 해제**한 뒤 브라우저에서 **`Ctrl + F5`** 하시면 에이전트 4종(Claude·Codex·Antigravity·Muse) 커스텀 도로롱 시트가 바로 적용됩니다.

에이전트별로 원하는 도로롱콘·커스텀 캐릭터를 직접 바꾸고 싶다면 **바로 이 폴더**에 아래 파일 이름으로 넣어 주세요.

## 에이전트별 커스텀 시트 파일명

| 에이전트 | PNG 시트 | JSON 메타데이터 |
|---|---|---|
| Claude | `agent_claude.local.png` | `agent_claude.local.json` |
| Codex | `agent_codex.local.png` | `agent_codex.local.json` |
| Antigravity | `agent_antigravity.local.png` | `agent_antigravity.local.json` |
| Muse | `agent_muse.local.png` | `agent_muse.local.json` |

- `*.local.png` / `*.local.json`은 `.gitignore`에 등록되어 있어 본인 PC에만 유지됩니다.
- 파일을 넣은 뒤 브라우저에서 **`Ctrl + F5`** 하면 바로 적용되며, 우측 상단 **`🛠 편집 모드` → `캐릭터 시트`** 탭에서 동작별 애니메이션과 프레임을 확인할 수 있습니다.

## 시작 예시 (`agent_example.json`)

1. 같은 폴더의 `agent_example.json`을 복사해 `agent_claude.local.json` 등으로 이름을 바꿉니다.
2. `128×128` 정사각형 셀을 가로로 프레임 수만큼, 세로로 동작 수(최대 16행)만큼 배치한 투명 배경 PNG를 `agent_claude.local.png`로 저장합니다.
3. `.mp4` 파일 여러 개로 자동 빌드하려면 아무 폴더에 `.mp4`를 모은 뒤 프로젝트 루트에서 실행합니다:
   ```powershell
   py scripts/build_agent_sheets.py <mp4_폴더_경로>
   ```

자세한 형식과 동작 목록은 [docs/CHARACTER-SKINS.md](../../../docs/CHARACTER-SKINS.md)를 참고하세요.
