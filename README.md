# QR Attend

A small React and Node demo for recording classroom attendance with QR codes. Student check-ins are written to a shared server data file, so the teacher can review the same records from the teacher account.

## Run the project

Use Node.js 20.19+ (or 22.12+) and install the client packages once:

```sh
cd client
npm install
cd ..
npm run dev
```

The Vite page normally opens at `http://localhost:5173`. The API runs on port `3001`; the Vite development server forwards `/api` requests to it. Stop both services with Ctrl+C in the terminal running `npm run dev`.

## Demo teacher account

- Email: `teacher@demo.com`
- Password: `Teacher123!`

Students create an account with their name, student ID, and password, then sign in with their student ID and password.

## How attendance is saved

The API writes students, sessions, and attendance records to `server/data/attendance.json`. A scanned record includes the student's name and ID, the class session, and the scan time. The teacher can view each session's present/absent roster and download it as a CSV file. Duplicate scans for the same student and session are ignored. Classroom QR codes expire after the duration selected by the teacher.

Keep the API server running while students scan. Anyone who opens the same deployed app will write to that server's data file. Back up `server/data/attendance.json` if you need to preserve the demo data.

## Camera access and deployment

Browsers allow camera access on `localhost` or on an HTTPS site. For students using other devices, deploy the app behind HTTPS and configure the API/data storage for that host. The included JSON file store and built-in demo teacher password are for local demos and coursework, not production use. Production deployment should use a managed database, private teacher credentials, HTTPS, and stronger session management.

The API accepts `DEMO_TEACHER_EMAIL`, `DEMO_TEACHER_PASSWORD`, `API_PORT`, and `API_HOST` environment variables. Do not use the demo credentials on a public deployment.
