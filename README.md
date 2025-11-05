# Notion Sync UI

Render용 노션 접수건 동기화 웹 UI입니다. `sync_hanam_requests_server_render.js`가 Express 서버를 제공하고, 내부적으로 `sync_hanam_requests_to_notion.js`를 호출해 Postgres → Notion 동기화를 수행합니다.

## 실행

```bash
npm install
npm start
```

필수 환경 변수는 Render 대시보드나 `.env`(로컬 테스트용)에 설정합니다.

- `NOTION_TOKEN`
- `NOTION_DATABASE_ID`
- `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`

웹 UI는 `/`에서 센터와 기간을 받아 Notion으로 동기화합니다.
