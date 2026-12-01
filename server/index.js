import { randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const serverDirectory = dirname(fileURLToPath(import.meta.url));
const dataDirectory = join(serverDirectory, 'data');
const dataFile = join(dataDirectory, 'attendance.json');
const port = Number(process.env.API_PORT || 3001);
const host = process.env.API_HOST || '0.0.0.0';
const teacherEmail = (process.env.DEMO_TEACHER_EMAIL || 'teacher@demo.com').toLowerCase();
const teacherPassword = process.env.DEMO_TEACHER_PASSWORD || 'Teacher123!';
const authTokens = new Map();

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

let store = { users: [], sessions: [], attendance: [] };
let pendingWrite = Promise.resolve();

async function loadStore() {
  await mkdir(dataDirectory, { recursive: true });
  try {
    const parsed = JSON.parse(await readFile(dataFile, 'utf8'));
    store = {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      attendance: Array.isArray(parsed.attendance) ? parsed.attendance : [],
    };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await saveStore();
  }
}

function saveStore() {
  const snapshot = JSON.stringify(store, null, 2);
  pendingWrite = pendingWrite.then(async () => {
    const temporaryFile = `${dataFile}.${process.pid}.tmp`;
    await writeFile(temporaryFile, snapshot, 'utf8');
    await rename(temporaryFile, dataFile);
  });
  return pendingWrite;
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

function csvCell(value) {
  const stringValue = String(value ?? '');
  const safeValue = /^[=+@\-\t\r]/.test(stringValue) ? `'${stringValue}` : stringValue;
  return `"${safeValue.replaceAll('"', '""')}"`;
}

function sendCsv(response, rows, filename) {
  const csv = rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
  response.writeHead(200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="${filename}"`,
    'cache-control': 'no-store',
  });
  response.end(`\uFEFF${csv}`);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1_000_000) throw new ApiError(413, 'Request is too large.');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ApiError(400, 'Request body must be valid JSON.');
  }
}

function cleanStudent(user) {
  return { id: user.id, role: 'student', name: user.name, studentId: user.studentId };
}

function bearerToken(request) {
  const value = request.headers.authorization || '';
  return value.startsWith('Bearer ') ? value.slice(7) : '';
}

function requireUser(request, role) {
  const user = authTokens.get(bearerToken(request));
  if (!user) throw new ApiError(401, 'Please sign in again.');
  if (role && user.role !== role) throw new ApiError(403, 'You do not have access to this page.');
  return user;
}

function issueToken(user) {
  const token = randomBytes(32).toString('base64url');
  authTokens.set(token, user);
  return token;
}

function authResponse(response, user) {
  sendJson(response, 200, { token: issueToken(user), user });
}

function validPassword(password) {
  return typeof password === 'string' && password.length >= 8 && password.length <= 128;
}

async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const key = await scrypt(password, salt, 64);
  return `${salt}:${key.toString('hex')}`;
}

async function verifyPassword(password, storedHash) {
  if (typeof storedHash !== 'string' || !storedHash.includes(':')) return false;
  const [salt, originalHex] = storedHash.split(':');
  const original = Buffer.from(originalHex, 'hex');
  const attempt = await scrypt(password, salt, original.length);
  return original.length === attempt.length && timingSafeEqual(original, attempt);
}

function normalizeStudentId(value) {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

function expireSessions() {
  const now = Date.now();
  let changed = false;
  for (const session of store.sessions) {
    if (session.status === 'active' && Date.parse(session.expiresAt) <= now) {
      session.status = 'expired';
      changed = true;
    }
  }
  if (changed) void saveStore();
}

function teacherSession(session) {
  return {
    id: session.id,
    className: session.className,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
    status: session.status,
    qrPayload: session.qrPayload,
    presentCount: store.attendance.filter((record) => record.sessionId === session.id).length,
  };
}

function makeReport(sessionId) {
  const session = store.sessions.find((item) => item.id === sessionId);
  if (!session) throw new ApiError(404, 'Attendance session not found.');
  const records = new Map(
    store.attendance
      .filter((record) => record.sessionId === sessionId)
      .map((record) => [record.userId, record])
  );
  const students = store.users
    .filter((user) => user.role === 'student')
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((user) => {
      const record = records.get(user.id);
      return {
        name: user.name,
        studentId: user.studentId,
        status: record ? 'Present' : 'Absent',
        scannedAt: record?.scannedAt || '',
      };
    });
  return {
    session: teacherSession(session),
    students,
    totals: {
      present: students.filter((student) => student.status === 'Present').length,
      absent: students.filter((student) => student.status === 'Absent').length,
      enrolled: students.length,
    },
  };
}

function routeMatch(pathname, pattern) {
  const match = pathname.match(pattern);
  return match ? decodeURIComponent(match[1]) : null;
}

async function handle(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  const { pathname, searchParams } = url;
  expireSessions();

  if (request.method === 'GET' && pathname === '/api/health') {
    return sendJson(response, 200, { ok: true });
  }

  if (request.method === 'POST' && pathname === '/api/auth/register') {
    const body = await readJson(request);
    const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
    const studentId = normalizeStudentId(body.studentId);
    if (name.length < 2 || name.length > 80) throw new ApiError(400, 'Enter a name between 2 and 80 characters.');
    if (studentId.length < 2 || studentId.length > 32) throw new ApiError(400, 'Enter a student ID between 2 and 32 characters.');
    if (!validPassword(body.password)) throw new ApiError(400, 'Password must be 8 to 128 characters.');
    if (store.users.some((user) => user.studentId === studentId)) throw new ApiError(409, 'That student ID is already registered.');
    const passwordHash = await hashPassword(body.password);
    if (store.users.some((user) => user.studentId === studentId)) throw new ApiError(409, 'That student ID is already registered.');
    const user = {
      id: randomUUID(),
      role: 'student',
      name,
      studentId,
      passwordHash,
      createdAt: new Date().toISOString(),
    };
    store.users.push(user);
    await saveStore();
    return authResponse(response, cleanStudent(user));
  }

  if (request.method === 'POST' && pathname === '/api/auth/login') {
    const body = await readJson(request);
    if (body.role === 'teacher') {
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (email !== teacherEmail || password !== teacherPassword) throw new ApiError(401, 'Teacher email or password is incorrect.');
      return authResponse(response, { id: 'teacher', role: 'teacher', name: 'Teacher', email: teacherEmail });
    }
    if (body.role !== 'student') throw new ApiError(400, 'Choose a valid account type.');
    const studentId = normalizeStudentId(body.studentId);
    const user = store.users.find((item) => item.role === 'student' && item.studentId === studentId);
    if (!user || !(await verifyPassword(String(body.password || ''), user.passwordHash))) {
      throw new ApiError(401, 'Student ID or password is incorrect.');
    }
    return authResponse(response, cleanStudent(user));
  }

  if (request.method === 'GET' && pathname === '/api/auth/me') {
    const user = requireUser(request);
    return sendJson(response, 200, { user });
  }

  if (request.method === 'POST' && pathname === '/api/auth/logout') {
    authTokens.delete(bearerToken(request));
    return sendJson(response, 200, { ok: true });
  }

  if (request.method === 'GET' && pathname === '/api/student/attendance') {
    const user = requireUser(request, 'student');
    const records = store.attendance
      .filter((record) => record.userId === user.id)
      .sort((left, right) => right.scannedAt.localeCompare(left.scannedAt));
    return sendJson(response, 200, { records });
  }

  if (request.method === 'POST' && pathname === '/api/teacher/sessions') {
    requireUser(request, 'teacher');
    const body = await readJson(request);
    const className = typeof body.className === 'string' ? body.className.trim().replace(/\s+/g, ' ') : '';
    const duration = Number(body.durationMinutes || 5);
    if (className.length < 2 || className.length > 100) throw new ApiError(400, 'Enter a class or session name.');
    if (!Number.isInteger(duration) || duration < 1 || duration > 60) throw new ApiError(400, 'QR duration must be between 1 and 60 minutes.');
    const now = new Date();
    const session = {
      id: randomUUID(),
      className,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + duration * 60_000).toISOString(),
      status: 'active',
      qrPayload: '',
    };
    session.qrPayload = JSON.stringify({ type: 'attendance-session', sessionId: session.id, expiresAt: session.expiresAt });
    store.sessions.push(session);
    await saveStore();
    return sendJson(response, 201, { session: teacherSession(session) });
  }

  if (request.method === 'GET' && pathname === '/api/teacher/sessions') {
    requireUser(request, 'teacher');
    const sessions = [...store.sessions]
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .map(teacherSession);
    return sendJson(response, 200, { sessions });
  }

  const closeSessionId = routeMatch(pathname, /^\/api\/teacher\/sessions\/([^/]+)\/close$/);
  if (request.method === 'POST' && closeSessionId) {
    requireUser(request, 'teacher');
    const session = store.sessions.find((item) => item.id === closeSessionId);
    if (!session) throw new ApiError(404, 'Attendance session not found.');
    session.status = 'closed';
    await saveStore();
    return sendJson(response, 200, { session: teacherSession(session) });
  }

  if (request.method === 'POST' && pathname === '/api/attendance/scan') {
    const user = requireUser(request, 'student');
    const body = await readJson(request);
    if (typeof body.qrPayload !== 'string') throw new ApiError(400, 'Scan the teacher QR code to continue.');
    let payload;
    try {
      payload = JSON.parse(body.qrPayload);
    } catch {
      throw new ApiError(400, 'This QR code is not valid for attendance.');
    }
    if (payload.type !== 'attendance-session' || typeof payload.sessionId !== 'string') {
      throw new ApiError(400, 'This QR code is not valid for attendance.');
    }
    const session = store.sessions.find((item) => item.id === payload.sessionId);
    if (!session) throw new ApiError(404, 'This attendance session could not be found.');
    if (session.status !== 'active' || Date.parse(session.expiresAt) <= Date.now()) {
      session.status = session.status === 'closed' ? 'closed' : 'expired';
      await saveStore();
      throw new ApiError(410, 'This QR code has expired. Ask your teacher for a new one.');
    }
    const existing = store.attendance.find((record) => record.userId === user.id && record.sessionId === session.id);
    if (existing) return sendJson(response, 200, { duplicate: true, message: 'Your attendance is already saved for this class.', record: existing });

    const record = {
      id: randomUUID(),
      userId: user.id,
      studentId: user.studentId,
      studentName: user.name,
      sessionId: session.id,
      sessionName: session.className,
      scannedAt: new Date().toISOString(),
      status: 'Present',
    };
    store.attendance.push(record);
    await saveStore();
    return sendJson(response, 201, { duplicate: false, message: 'Attendance saved with your teacher.', record });
  }

  if (request.method === 'GET' && pathname === '/api/teacher/report') {
    requireUser(request, 'teacher');
    const sessionId = searchParams.get('sessionId') || '';
    return sendJson(response, 200, makeReport(sessionId));
  }

  if (request.method === 'GET' && pathname === '/api/teacher/report.csv') {
    requireUser(request, 'teacher');
    const report = makeReport(searchParams.get('sessionId') || '');
    const rows = [
      ['Class', report.session.className],
      ['Session started', report.session.createdAt],
      [],
      ['Student name', 'Student ID', 'Status', 'Scanned at'],
      ...report.students.map((student) => [student.name, student.studentId, student.status, student.scannedAt]),
    ];
    return sendCsv(response, rows, 'attendance-report.csv');
  }

  throw new ApiError(404, 'API endpoint not found.');
}

const server = createServer((request, response) => {
  handle(request, response).catch((error) => {
    const status = error instanceof ApiError ? error.status : 500;
    if (status === 500) console.error(error);
    if (response.headersSent) return response.destroy();
    sendJson(response, status, { error: status === 500 ? 'The server could not complete that request.' : error.message });
  });
});

loadStore()
  .then(() => {
    server.listen(port, host, () => {
      console.log(`QR Attend API listening at http://${host}:${port}`);
      console.log(`Demo teacher: ${teacherEmail} / ${teacherPassword}`);
    });
  })
  .catch((error) => {
    console.error('Could not load the attendance store:', error);
    process.exitCode = 1;
  });

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
