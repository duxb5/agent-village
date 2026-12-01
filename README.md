# Agent Village

내 PC에서 실행 중인 AI 코딩 에이전트(Claude Code, Codex, Antigravity, 선택적 Meta Muse)의 실시간 세션 활동과 프로젝트·MCP·인증·스킬·연관 관계를 3층 2D 마을과 우측 **Ecosystem Overview**, 게임식 방·가구 편집기로 시각화하는 로컬 전용 웹 앱이다.

- **외부 전송 없음**: 기본 설정에서는 모든 데이터를 내 PC(`127.0.0.1`) 안에서만 읽고 표시한다.
- **의존성 0**: Python 3.11+ 표준 라이브러리와 정적 HTML/JS만 사용해 `pip install`이나 `npm install`이 필요 없다.

## 실행 방법

### 처음 쓰는 PC (1~3분)

필요한 것: **Python 3.11 이상**, 브라우저, 그리고 Claude Code · Codex · Antigravity 중 하나 이상(로컬 세션 로그를 읽어 캐릭터가 나타난다).

#### 방법 1. 터미널로 실행 (추천)

```powershell
git clone https://github.com/duxb5/agent-village.git
cd agent-village
py village.py
```

macOS·Linux는 `python3 village.py` 또는 `./village.sh`를 실행한다. 백그라운드로 서버가 켜지고 브라우저가 자동으로 열린다.

#### 방법 2. Git 없이 ZIP으로 실행

1. GitHub 페이지 상단 **`Code` → `Download ZIP`** 클릭 후 압축을 푼다.
2. 폴더 안에서 **Windows는 `Agent Village 켜기.vbs`**, **macOS는 `Agent Village.command`**를 더블클릭한다.
   - 처음 실행 시 OS 보안 경고가 뜰 수 있으며, 터미널에서 `py village.py` / `python3 village.py`로 실행하면 경고 없이 바로 켜진다.

처음 켤 때 내 Git 저장소들을 자동으로 정리해 방을 만든다(아래 '처음 켤 때 자동 구조화').

| 하고 싶은 것 | 명령 | 더블클릭 |
|---|---|---|
| 켜기 | `py village.py` | Windows `Agent Village 켜기.vbs`, macOS `Agent Village.command` |
| 끄기 | `py village.py stop` | Windows `Agent Village 끄기.vbs` |
| 상태 | `py village.py status` | |
| 이 터미널에서 실행(로그 보기) | `py village.py run` | |

- 이미 켜져 있으면 브라우저만 연다. 18090 포트를 다른 프로그램이 쓰면 다음 빈 포트로 켠다. 끌 때는 켤 때 기록한 프로세스가 정말 Agent Village인지 확인한 뒤에만 끈다(다른 프로그램은 건드리지 않음).
- 옵션: `--port 18090`, `--no-browser`, `--config <설정 파일>`. 로그: `data/village.local.log`.
- Windows 로그인 자동 시작 등록/해제: `powershell -ExecutionPolicy Bypass -File scripts/install-startup.ps1` (해제 시 `-Uninstall`).
- 서버만 직접 띄우기: `py server.py --port 18090`.

실행 후 브라우저에서 `http://127.0.0.1:18090`을 연다.
- 데모 모드(목업 다중 세션 확인): `http://127.0.0.1:18090/?demo=1`
- **다른 PC에서(AgentWorkspace 없이) 쓸 때**: 설정 없이 켜면 Claude Code·Codex·Antigravity 세션이 실행 중인 Git 저장소마다 방이 자동으로 생긴다. 내 저장소들을 미리 방으로 보이게 하려면 `data/village.example.json`을 `data/village.local.json`(Git 무시)으로 복사해 `project_roots`에 저장소들이 들어 있는 폴더(예: `~/code`)를 적는다. 다른 위치의 설정 파일은 `py server.py --config <경로>`. 설정 파일이 없고 `~/AgentWorkspace/projects`가 있으면 예전처럼 그 구조를 쓴다.
- **처음 켤 때 자동 구조화**: `data/topology.local.json`(Git 무시)이 없으면 서버가 저장소마다 파일 종류·크기·README 첫 줄·최근 활동을 보고 성격·방 크기·층을 정해 한 번 저장한다(AI 없음, 외부 전송 없음). 집이 꽉 차면 오래 안 쓴 저장소를 숨기고, 에이전트가 그 저장소에서 일하면 다시 나타난다. 나중에 발견된 저장소도 같은 파일에 추가된다.
- **에이전트로 다듬기(선택)**: `data/village.local.json`에 `"first_run_agent": "claude"`(또는 `"codex"`)를 넣으면 처음 한 번 그 CLI가 설명·분류·관계선을 다듬는다. 내 토큰을 쓰고 저장소 이름·파일 종류·README 첫 줄이 그 AI 회사로 간다. 수동 실행: `py scripts/structure_projects.py --agent claude`, 처음부터 다시: `py scripts/structure_projects.py`
- Meta Muse 원격 상태 폴링 연결 시: `data/muse-bridge.example.json`을 `data/muse-bridge.local.json`(Git 무시)으로 복사해 `enabled: true`와 Cloudflare Worker의 읽기 전용 `GET /status` URL을 입력한다.

## 검사 방법

```powershell
py -m unittest discover -s tests -v
node --test tests/test_default_layout.mjs
node --check web/store.js
node --check web/village-canvas.js
node --check web/relations-overlay.js
node --check web/inspector.js
node --check web/app.js
git diff --check
```

## 캐릭터 그림 및 라이선스

- **코드 라이선스**: [MIT License](LICENSE)
- **캐릭터 그림**: 기본 캐릭터 도로롱은 「승리의 여신: 니케」(©SHIFT UP)의 캐릭터를 AI 도구로 그린 비영리 팬아트다(시프트업 2차 창작 가이드라인 범위, 판매·유료 사용 금지). 그림 파일이 없으면 코드로 그린 대체 캐릭터가 나온다. 에이전트마다 내 그림을 넣는 경로와 형식은 [캐릭터 그림 바꾸기](docs/CHARACTER-SKINS.md).

## 주요 문서

- [지인용 써 보기 안내](docs/FRIEND-TEST.md) · [캐릭터 그림 바꾸기](docs/CHARACTER-SKINS.md)

개발 기록(배포본에는 없음):

- [Agent Village 설계 문서](docs/superpowers/specs/2026-11-26-agent-village-design.md)
- [Agent Village 구현 계획서](docs/superpowers/plans/2026-11-26-agent-village.md)
- [가구 에셋 설계 및 아틀라스 재빌드](docs/superpowers/specs/2026-11-26-room-furniture-art-design.md)
- [2026-11-25 킥오프 브레인스토밍](docs/2026-11-25-kickoff-ideas.md)
- [다른 사람 PC 배포 계획](docs/2026-11-27-distribution-plan.md) · 공개 배포본 올리기: `py scripts/export_release.py --publish`(임시 폴더에서 만들어 `duxb5/agent-village`에 push, 뺄 목록 `release-exclude.txt`. 원본은 이 저장소 하나만 관리하고 배포 폴더를 `projects/` 안에 만들지 않는다)
- [작업 목록](TASKS.md) · [인수인계](HANDOFF.md) · [프로젝트 규칙](AGENTS.md)
