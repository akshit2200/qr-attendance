import { useCallback, useEffect, useRef, useState } from 'react';
import { Html5QrcodeScanner } from 'html5-qrcode';
import { QRCodeSVG } from 'qrcode.react';
import './App.css';

const AUTH_KEY = 'qrAttendAuth';

async function api(path, { token, ...options } = {}) {
  const headers = new Headers(options.headers || {});
  if (token) headers.set('authorization', `Bearer ${token}`);
  if (options.body && !headers.has('content-type')) headers.set('content-type', 'application/json');

  const response = await fetch(path, { ...options, headers });
  const contentType = response.headers.get('content-type') || '';
  const result = contentType.includes('application/json')
    ? await response.json()
    : await response.blob();
  if (!response.ok) throw new Error(result.error || 'Something went wrong. Please try again.');
  return result;
}

function formatDate(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function App() {
  const [auth, setAuth] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [page, setPage] = useState('home');
  const [role, setRole] = useState('student');
  const [registering, setRegistering] = useState(false);
  const [name, setName] = useState('');
  const [studentId, setStudentId] = useState('');
  const [email, setEmail] = useState('teacher@demo.com');
  const [password, setPassword] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attendance, setAttendance] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [sessionName, setSessionName] = useState('');
  const [durationMinutes, setDurationMinutes] = useState(5);
  const [createdSession, setCreatedSession] = useState(null);
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [report, setReport] = useState(null);
  const scannerRef = useRef(null);

  useEffect(() => {
    let active = true;
    const stored = localStorage.getItem(AUTH_KEY);
    if (!stored) {
      setAuthReady(true);
      return undefined;
    }

    try {
      const session = JSON.parse(stored);
      api('/api/auth/me', { token: session.token })
        .then(({ user }) => {
          if (active) {
            setAuth({ token: session.token, user });
            setPage(user.role === 'teacher' ? 'teacher' : 'student');
          }
        })
        .catch(() => localStorage.removeItem(AUTH_KEY))
        .finally(() => {
          if (active) setAuthReady(true);
        });
    } catch {
      localStorage.removeItem(AUTH_KEY);
      setAuthReady(true);
    }

    return () => { active = false; };
  }, []);

  const loadAttendance = useCallback(async () => {
    if (!auth || auth.user.role !== 'student') return;
    try {
      const data = await api('/api/student/attendance', { token: auth.token });
      setAttendance(data.records);
    } catch (requestError) {
      setError(requestError.message);
    }
  }, [auth]);

  const loadSessions = useCallback(async () => {
    if (!auth || auth.user.role !== 'teacher') return;
    try {
      const data = await api('/api/teacher/sessions', { token: auth.token });
      setSessions(data.sessions);
      setSelectedSessionId((current) => current || data.sessions[0]?.id || '');
    } catch (requestError) {
      setError(requestError.message);
    }
  }, [auth]);

  useEffect(() => {
    if (auth?.user.role === 'student') void loadAttendance();
    if (auth?.user.role === 'teacher') void loadSessions();
  }, [auth, page, loadAttendance, loadSessions]);

  useEffect(() => {
    if (!auth || auth.user.role !== 'teacher') return undefined;
    const refreshTeacherData = async () => {
      try {
        const data = await api('/api/teacher/sessions', { token: auth.token });
        setSessions(data.sessions);
        if (page === 'report' && selectedSessionId) {
          const nextReport = await api(`/api/teacher/report?sessionId=${encodeURIComponent(selectedSessionId)}`, { token: auth.token });
          setReport(nextReport);
        }
      } catch {
        // Keep the current report visible if a background refresh is briefly unavailable.
      }
    };
    const interval = window.setInterval(refreshTeacherData, 8000);
    return () => window.clearInterval(interval);
  }, [auth, page, selectedSessionId]);

  useEffect(() => {
    if (page !== 'scan' || !auth || auth.user.role !== 'student') return undefined;
    let handlingScan = false;
    const scanner = new Html5QrcodeScanner(
      'qr-reader',
      { fps: 10, qrbox: { width: 230, height: 230 } },
      false
    );
    scannerRef.current = scanner;

    scanner.render(async (qrPayload) => {
      if (handlingScan) return;
      handlingScan = true;
      try {
        const result = await api('/api/attendance/scan', {
          token: auth.token,
          method: 'POST',
          body: JSON.stringify({ qrPayload }),
        });
        setNotice(result.message);
        setError('');
        await scanner.clear().catch(() => {});
        setPage('confirmation');
        void loadAttendance();
      } catch (requestError) {
        setError(requestError.message);
        handlingScan = false;
      }
    }, () => {});

    return () => {
      scanner.clear().catch(() => {});
      scannerRef.current = null;
    };
  }, [page, auth, loadAttendance]);

  async function submitAuth(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const path = role === 'student' && registering ? '/api/auth/register' : '/api/auth/login';
      const body = role === 'teacher'
        ? { role, email, password }
        : registering
          ? { name, studentId, password }
          : { role, studentId, password };
      const result = await api(path, { method: 'POST', body: JSON.stringify(body) });
      const nextAuth = { token: result.token, user: result.user };
      localStorage.setItem(AUTH_KEY, JSON.stringify(nextAuth));
      setAuth(nextAuth);
      setPage(result.user.role === 'teacher' ? 'teacher' : 'student');
      setPassword('');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    if (auth) await api('/api/auth/logout', { token: auth.token, method: 'POST' }).catch(() => {});
    localStorage.removeItem(AUTH_KEY);
    setAuth(null);
    setAttendance([]);
    setSessions([]);
    setCreatedSession(null);
    setReport(null);
    setPage('home');
    setError('');
    setNotice('');
  }

  async function createSession(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const data = await api('/api/teacher/sessions', {
        token: auth.token,
        method: 'POST',
        body: JSON.stringify({ className: sessionName, durationMinutes: Number(durationMinutes) }),
      });
      setCreatedSession(data.session);
      setSelectedSessionId(data.session.id);
      await loadSessions();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function loadReport(sessionId = selectedSessionId) {
    if (!sessionId) return;
    setBusy(true);
    setError('');
    try {
      const data = await api(`/api/teacher/report?sessionId=${encodeURIComponent(sessionId)}`, { token: auth.token });
      setReport(data);
      setSelectedSessionId(sessionId);
      setPage('report');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function downloadCsv() {
    if (!selectedSessionId) return;
    setBusy(true);
    setError('');
    try {
      const csv = await api(`/api/teacher/report.csv?sessionId=${encodeURIComponent(selectedSessionId)}`, { token: auth.token });
      const objectUrl = URL.createObjectURL(csv);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = 'attendance-report.csv';
      anchor.click();
      URL.revokeObjectURL(objectUrl);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function closeSession(sessionId) {
    setError('');
    try {
      await api(`/api/teacher/sessions/${encodeURIComponent(sessionId)}/close`, {
        token: auth.token,
        method: 'POST',
      });
      if (createdSession?.id === sessionId) setCreatedSession(null);
      await loadSessions();
      if (selectedSessionId === sessionId && page === 'report') await loadReport(sessionId);
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  function changePage(nextPage) {
    setError('');
    setNotice('');
    setPage(nextPage);
  }

  if (!authReady) {
    return <div className="loading-screen"><span className="spinner" />Checking your session…</div>;
  }

  return (
    <div className="app-shell">
      <header className="navbar">
        <a className="brand" href="#home" onClick={(event) => { event.preventDefault(); changePage(auth?.user.role === 'teacher' ? 'teacher' : auth ? 'student' : 'home'); }}>
          <span className="brand-mark">Q</span>
          <span>QR Attend<small>SMART ATTENDANCE</small></span>
        </a>
        <div className="nav-right">
          <span className="nav-caption">Simple, secure class check-ins</span>
          {auth && (
            <>
              <span className="user-chip"><span className="online-dot" />{auth.user.name}</span>
              <button className="button button-quiet button-small" onClick={logout}>Log out</button>
            </>
          )}
        </div>
      </header>

      <main className="main-content">
        {(error || notice) && (
          <div className={`message-banner ${error ? 'message-error' : 'message-success'}`} role="status">
            <span>{error || notice}</span>
            <button aria-label="Dismiss message" onClick={() => { setError(''); setNotice(''); }}>×</button>
          </div>
        )}

        {!auth && (
          <section className="auth-layout">
            <div className="auth-intro">
              <span className="eyebrow"><span className="eyebrow-dot" /> ATTENDANCE, WITHOUT THE PAPERWORK</span>
              <h1>Class starts.<br /><em>Attendance is done.</em></h1>
              <p>Scan a classroom QR code, save each check-in, and keep the whole class in sync.</p>
              <div className="feature-line"><span>01</span><div><strong>One quick scan</strong><small>Students check in with their phone camera.</small></div></div>
              <div className="feature-line"><span>02</span><div><strong>One shared record</strong><small>Teachers see every saved student check-in.</small></div></div>
              <div className="feature-line"><span>03</span><div><strong>One clear report</strong><small>Review attendance or download a CSV.</small></div></div>
            </div>

            <section className="auth-card">
              <div className="auth-card-heading">
                <span className="eyebrow">WELCOME</span>
                <h2>{registering ? 'Create your student account' : 'Sign in to continue'}</h2>
                <p>Choose how you want to use QR Attend.</p>
              </div>

              <div className="role-switch" role="tablist" aria-label="Account type">
                <button className={role === 'student' ? 'role-tab selected' : 'role-tab'} onClick={() => { setRole('student'); setRegistering(false); setError(''); }} role="tab" aria-selected={role === 'student'}>Student</button>
                <button className={role === 'teacher' ? 'role-tab selected' : 'role-tab'} onClick={() => { setRole('teacher'); setRegistering(false); setError(''); }} role="tab" aria-selected={role === 'teacher'}>Teacher</button>
              </div>

              <form className="auth-form" onSubmit={submitAuth}>
                {role === 'student' && registering && (
                  <label>Full name<input autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Amandeep Singh" required minLength={2} maxLength={80} /></label>
                )}
                {role === 'teacher' ? (
                  <label>Teacher email<input type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} required /></label>
                ) : (
                  <label>Student ID<input autoComplete="username" value={studentId} onChange={(event) => setStudentId(event.target.value)} placeholder="Enter your student ID" required minLength={2} maxLength={32} /></label>
                )}
                <label>Password<input type="password" autoComplete={registering ? 'new-password' : 'current-password'} value={password} onChange={(event) => setPassword(event.target.value)} placeholder={registering ? 'At least 8 characters' : 'Enter your password'} required minLength={8} maxLength={128} /></label>
                <button className="button button-primary button-wide" type="submit" disabled={busy}>{busy ? 'Please wait…' : registering ? 'Create student account' : 'Sign in'}<span aria-hidden="true">→</span></button>
              </form>

              {role === 'student' ? (
                <p className="auth-toggle">{registering ? 'Already registered?' : 'New student?'} <button onClick={() => { setRegistering(!registering); setError(''); }}> {registering ? 'Sign in' : 'Create an account'}</button></p>
              ) : (
                <div className="demo-credentials"><strong>Demo teacher account</strong><span>teacher@demo.com</span><span>Teacher123!</span></div>
              )}
              <p className="privacy-note"><span>●</span> Attendance is stored on this project’s server and shared with its teacher.</p>
            </section>
          </section>
        )}

        {auth?.user.role === 'student' && page === 'student' && (
          <section className="dashboard-page">
            <div className="page-heading">
              <div><span className="eyebrow">STUDENT PORTAL</span><h1>Good to see you, {auth.user.name.split(' ')[0]}.</h1><p>Your attendance is saved with your teacher as soon as you scan.</p></div>
              <button className="button button-primary" onClick={() => changePage('scan')}><span className="scan-glyph">⌗</span> Scan classroom QR</button>
            </div>

            <div className="summary-grid student-summary">
              <article className="summary-card summary-highlight"><span className="summary-icon">✓</span><div><small>ATTENDANCE RECORDS</small><strong>{attendance.length}</strong><p>Saved check-ins</p></div></article>
              <article className="summary-card"><span className="summary-icon pale">ID</span><div><small>STUDENT ID</small><strong className="summary-id">{auth.user.studentId}</strong><p>Registered student</p></div></article>
            </div>

            <section className="panel">
              <div className="panel-heading"><div><span className="eyebrow">YOUR RECORD</span><h2>Recent attendance</h2></div><span className="muted-count">{attendance.length} total</span></div>
              {attendance.length ? (
                <div className="table-wrap"><table><thead><tr><th>CLASS / SESSION</th><th>DATE & TIME</th><th>STATUS</th></tr></thead><tbody>
                  {attendance.slice(0, 10).map((record) => <tr key={record.id}><td><strong>{record.sessionName}</strong></td><td>{formatDate(record.scannedAt)}</td><td><span className="status status-present">Present</span></td></tr>)}
                </tbody></table></div>
              ) : <div className="empty-state"><span className="empty-icon">⌗</span><strong>No check-ins yet</strong><p>Scan a QR code from your teacher to save your first attendance record.</p><button className="button button-secondary" onClick={() => changePage('scan')}>Scan a classroom QR</button></div>}
            </section>
          </section>
        )}

        {auth?.user.role === 'student' && page === 'scan' && (
          <section className="scan-page panel narrow-panel">
            <button className="back-link" onClick={() => changePage('student')}>← Back to dashboard</button>
            <span className="eyebrow">STUDENT CHECK-IN</span><h1>Scan the classroom QR</h1>
            <p className="scan-instruction">Allow camera access, then point your camera at the QR code shown by your teacher.</p>
            <div id="qr-reader" />
            <p className="fine-print">Your check-in is saved on the attendance server, so your teacher can see it in the session report.</p>
          </section>
        )}

        {auth?.user.role === 'student' && page === 'confirmation' && (
          <section className="confirmation-card panel narrow-panel">
            <div className="success-mark">✓</div><span className="eyebrow">CHECK-IN COMPLETE</span><h1>You're marked present.</h1>
            <p>{notice || 'Your attendance was saved with your teacher.'}</p>
            <button className="button button-primary" onClick={() => changePage('student')}>Back to dashboard</button>
          </section>
        )}

        {auth?.user.role === 'teacher' && page === 'teacher' && (
          <section className="dashboard-page teacher-dashboard">
            <div className="page-heading">
              <div><span className="eyebrow">TEACHER WORKSPACE</span><h1>Attendance overview</h1><p>Create a class QR and keep each scanned student record in one place.</p></div>
              <button className="button button-secondary" onClick={() => loadSessions()}><span aria-hidden="true">↻</span> Refresh records</button>
            </div>

            <div className="summary-grid">
              <article className="summary-card summary-highlight"><span className="summary-icon">▣</span><div><small>SESSIONS</small><strong>{sessions.length}</strong><p>Created for your classes</p></div></article>
              <article className="summary-card"><span className="summary-icon pale">✓</span><div><small>SCANNED CHECK-INS</small><strong>{sessions.reduce((total, session) => total + session.presentCount, 0)}</strong><p>Saved across all sessions</p></div></article>
              <article className="summary-card"><span className="summary-icon pale">◷</span><div><small>ACTIVE QR CODES</small><strong>{sessions.filter((session) => session.status === 'active').length}</strong><p>Codes accepting check-ins</p></div></article>
            </div>

            <div className="teacher-grid">
              <section className="panel create-panel">
                <div className="panel-heading"><div><span className="eyebrow">NEW CLASS SESSION</span><h2>Generate attendance QR</h2></div></div>
                <p className="panel-copy">Students scan this code to save their name, ID and check-in time to your report.</p>
                <form className="session-form" onSubmit={createSession}>
                  <label>Class or session name<input value={sessionName} onChange={(event) => setSessionName(event.target.value)} placeholder="e.g. Biology · Period 2" required minLength={2} maxLength={100} /></label>
                  <label>QR code stays active<select value={durationMinutes} onChange={(event) => setDurationMinutes(event.target.value)}><option value="2">2 minutes</option><option value="5">5 minutes</option><option value="10">10 minutes</option><option value="15">15 minutes</option><option value="30">30 minutes</option><option value="60">60 minutes</option></select></label>
                  <button className="button button-primary button-wide" type="submit" disabled={busy}>Generate QR <span aria-hidden="true">→</span></button>
                </form>

                {createdSession && (
                  <div className="generated-qr">
                    <div className="qr-canvas"><QRCodeSVG value={createdSession.qrPayload} size={220} includeMargin /></div>
                    <strong>{createdSession.className}</strong>
                    <span>Expires {formatDate(createdSession.expiresAt)}</span>
                    <button className="text-button danger-text" onClick={() => closeSession(createdSession.id)}>Close this QR now</button>
                  </div>
                )}
              </section>

              <section className="panel sessions-panel">
                <div className="panel-heading"><div><span className="eyebrow">SAVED DATA</span><h2>Your class sessions</h2></div><span className="muted-count">{sessions.length} total</span></div>
                {sessions.length ? (
                  <div className="session-list">{sessions.map((session) => (
                    <article className="session-item" key={session.id}>
                      <div className="session-item-main"><span className={`status ${session.status === 'active' ? 'status-active' : session.status === 'closed' ? 'status-closed' : 'status-expired'}`}>{session.status}</span><h3>{session.className}</h3><p>{formatDate(session.createdAt)}</p></div>
                      <div className="session-item-side"><strong>{session.presentCount}</strong><small>scanned</small><button className="text-button" onClick={() => loadReport(session.id)}>View report →</button></div>
                    </article>
                  ))}</div>
                ) : <div className="empty-state compact-empty"><span className="empty-icon">▣</span><strong>No sessions yet</strong><p>Generate a QR code to start collecting class attendance.</p></div>}
              </section>
            </div>
          </section>
        )}

        {auth?.user.role === 'teacher' && page === 'report' && (
          <section className="dashboard-page report-page">
            <button className="back-link" onClick={() => changePage('teacher')}>← Back to teacher overview</button>
            <div className="page-heading report-heading">
              <div><span className="eyebrow">SESSION REPORT</span><h1>{report?.session.className || 'Attendance report'}</h1><p>Students who checked in are saved here with their scan time.</p></div>
              <button className="button button-primary" onClick={downloadCsv} disabled={busy || !report?.students.length}>Download CSV <span aria-hidden="true">↓</span></button>
            </div>
            <div className="report-toolbar"><label>Choose a session<select value={selectedSessionId} onChange={(event) => { setSelectedSessionId(event.target.value); void loadReport(event.target.value); }}><option value="">Select a session</option>{sessions.map((session) => <option key={session.id} value={session.id}>{session.className} · {formatDate(session.createdAt)}</option>)}</select></label><span>Started {formatDate(report?.session.createdAt)}</span></div>
            {report && <>
              <div className="summary-grid report-summary">
                <article className="summary-card summary-highlight"><span className="summary-icon">✓</span><div><small>PRESENT</small><strong>{report.totals.present}</strong><p>Scanned in</p></div></article>
                <article className="summary-card"><span className="summary-icon pale">–</span><div><small>ABSENT</small><strong>{report.totals.absent}</strong><p>Not checked in</p></div></article>
                <article className="summary-card"><span className="summary-icon pale">ID</span><div><small>REGISTERED</small><strong>{report.totals.enrolled}</strong><p>Student accounts</p></div></article>
              </div>
              <section className="panel report-table-panel">
                <div className="panel-heading"><div><span className="eyebrow">ATTENDANCE ROSTER</span><h2>Student records</h2></div><span className="muted-count">{report.students.length} students</span></div>
                {report.students.length ? <div className="table-wrap"><table><thead><tr><th>STUDENT</th><th>STUDENT ID</th><th>CHECK-IN TIME</th><th>STATUS</th></tr></thead><tbody>{report.students.map((student) => <tr key={student.studentId}><td><strong>{student.name}</strong></td><td>{student.studentId}</td><td>{student.scannedAt ? formatDate(student.scannedAt) : '—'}</td><td><span className={`status ${student.status === 'Present' ? 'status-present' : 'status-absent'}`}>{student.status}</span></td></tr>)}</tbody></table></div> : <div className="empty-state"><span className="empty-icon">♙</span><strong>No students registered</strong><p>Students appear in this report after they create their account.</p></div>}
              </section>
            </>}
          </section>
        )}
      </main>

      <footer className="footer"><span>QR Attend</span><span>Class check-ins, kept together.</span><span>© 2026</span></footer>
    </div>
  );
}

export default App;
