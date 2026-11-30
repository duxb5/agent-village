# Agent Village 써 보기 (지인용, 약 10분)

부탁하는 것: 아래 순서대로 켜 보고, 끝의 질문에 답해 주세요. 막히면 그 자리에서 멈추고 화면을 캡처해 주면 됩니다.

## 준비물

- Python 3.11 이상 (`python --version` 또는 `py --version`으로 확인, 없으면 https://www.python.org/downloads/ )
- Git, 브라우저
- Claude Code·Codex·Antigravity 중 하나 이상 (평소 쓰는 그대로)
- GitHub 초대 수락 (`duxb5/agent-village`은 비공개 저장소)

## 순서

1. 받기
   ```
   git clone https://github.com/duxb5/agent-village.git
   cd agent-village
   ```
2. 켜기 — Windows: `py village.py` · macOS/Linux: `python3 village.py` (또는 `./village.sh`)
   - 브라우저가 열리고 집 평면도가 보이면 성공. 안 열리면 터미널에 나온 주소를 직접 열기.
3. 평소처럼 에이전트로 일하기 (아무 Git 저장소에서 1~2분)
   - 그 저장소 이름의 방이 생기고 캐릭터가 들어오는지 봅니다. 새로고침은 필요 없어야 합니다.
4. 층 버튼(좌하단 `B1`·`1F`·`2F`)으로 층을 옮겨 보기
5. (선택) 내 저장소들을 미리 방으로 보고 싶으면 `data/village.example.json`을 `data/village.local.json`으로 복사하고 `project_roots`에 저장소가 들어 있는 폴더를 적은 뒤 끄고 다시 켜기
6. 끄기 — `py village.py stop` (macOS/Linux: `python3 village.py stop`)

## 알아 두면 좋은 것

- 모든 것이 내 PC 안에서만 돈다. 외부로 보내는 것 없음(127.0.0.1 전용). 에이전트 대화 로그를 읽어서 보여 준다.
- 처음 켤 때 내 Git 저장소들을 한 번 훑어 방을 만든다(파일 종류·크기·README 첫 줄). 결과는 `data/topology.local.json`.
- 캐릭터는 기본 도트 도로롱으로 보인다(의상 캐릭터 시트는 만든 사람 PC 전용).
- 로그: `data/village.local.log`

## 알려 주세요

1. 켜기까지 몇 분 걸렸나요? 막힌 곳이 있었나요? (명령, 오류 문구 그대로)
2. 내 저장소 이름의 방이 생겼나요? 엉뚱한 방(도구 폴더 등)이 생기진 않았나요?
3. 캐릭터가 내 작업 상태(일하는 중·생각 중·쉬는 중)와 맞게 보였나요?
4. 방이 겹치거나 한쪽에 몰려 보이진 않았나요? (층별 화면 캡처)
5. OS와 Python 버전, 쓰는 에이전트
6. 계속 켜 두고 싶을 만큼 쓸모 있었나요? 뭐가 있으면 좋겠나요?
