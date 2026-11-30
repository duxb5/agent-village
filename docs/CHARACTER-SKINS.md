# 캐릭터 그림 바꾸기

## 기본 그림과 출처

- 기본 캐릭터는 도로롱이다. 「승리의 여신: 니케」(©SHIFT UP)의 캐릭터를 AI 도구로 그린 비영리 팬아트이며, 시프트업 2차 창작 가이드라인(<https://policy.shiftup.co.kr/ip/kr/index.html>)의 비영리·팬 활동 범위에서만 쓴다. 판매하거나 유료 서비스에 넣지 않는다.
- 파일: `assets/sprites/dororong/spritesheet_hq2x.png`(원본 10행), `assets/sprites/dororong/spritesheet_motions.png`(화면이 쓰는 24행 시트, `scripts/build_dororong_motion_sheet.py`로 만듦).
- 그림 파일이 없거나 못 읽으면 코드로 그린 동그란 대체 캐릭터가 나온다. 상태(생각·작업·대기·오류·잠·완료)마다 눈·표시·움직임이 달라서 그림 없이도 상태를 읽을 수 있다.

## 내 그림 넣기 (에이전트별, 추천)

에이전트마다 다른 캐릭터를 쓰려면 아래 두 파일을 만든다. 이름이 `.local.`로 끝나서 Git에 올라가지 않는다.

```
assets/sprites/dororong/agent_<에이전트>.local.png
assets/sprites/dororong/agent_<에이전트>.local.json
```

- `<에이전트>`: `claude`, `codex`, `antigravity`, `muse`
- PNG: 정사각형 칸을 가로로 이어 붙인 한 줄이 동작 하나. 배경은 투명.
- JSON:

```json
{
  "cell": 128,
  "rows": {
    "idle":  { "row": 0, "frames": 6,  "frameMs": 120 },
    "work":  { "row": 1, "frames": 8,  "frameMs": 100 },
    "think": { "row": 2, "frames": 8,  "frameMs": 110, "scale": 1.2 }
  }
}
```

- `cell`: 칸 한 변(px). `row`: 몇 번째 줄(0부터). `frames`: 그 줄의 칸 수. `frameMs`: 칸 하나를 보여 주는 시간. `scale`(선택): 그 동작만 크게/작게.
- 쓸 수 있는 동작 이름. `idle`은 꼭 넣는다(없는 동작은 `idle`로 대신 나옴):

| 이름 | 언제 |
|---|---|
| `idle` | 쉬는 중 |
| `idleLong` | 한참 쉬는 중 |
| `sleep` / `sleepDeep` | 10분 넘게 쉼 / 아주 오래 쉼 |
| `think` / `thinkLong` | 생각 중 / 오래 생각 중 |
| `work` | 도구로 작업 중 |
| `wait` | 승인 대기 |
| `error` / `errorBig` | 오류 / 오류 연속 |
| `done` | 작업 끝 |
| `testPass` / `testFail` | 테스트 통과 / 실패 |
| `send` / `recv` | 다른 에이전트에 일 보냄 / 받음 |
| `sub` | 서브에이전트(작게 그려짐) |

- 넣은 뒤 브라우저를 새로 고치면 된다. 서버는 파일이 있는 에이전트만 알려 준다(`/api/casts`).

### 움직이는 짤(mp4·gif)에서 만들기

움직이는 이모티콘 영상이 있으면 `scripts/agent_cast.json`에 동작별 영상을 적고 `py -I scripts/build_agent_sheets.py <영상 폴더>`로 위 두 파일을 만든다(흰 배경 자동 제거, 픽셀아트 화풍 경고). 남이 그린 이모티콘은 각자 PC에서만 쓰고 다시 배포하지 않는다.

## 기본 시트 자체를 바꾸기 (고급)

`spritesheet_motions.png`는 8칸 × 24줄, 칸 192×208이다. 줄 번호와 동작의 짝은 `web/village-canvas.js`의 `STATE_TO_ROW`·`MOTION_ROW`에 있다. 같은 크기로 바꿔 넣고 같은 파일의 `SPRITE_VERSION`을 올리면 브라우저가 새 그림을 읽는다. 비서 도로롱과 기본 캐릭터가 이 시트를 쓴다.
