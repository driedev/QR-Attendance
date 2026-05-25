/* =====================================================
   QR ATTENDANCE SYSTEM — FULL SCRIPT
   CCS / College of Computer Studies
   Camera: getUserMedia + jsQR (no external scanner lib needed)
   ===================================================== */

// ─── CONSTANTS ───────────────────────────────────────
const STUDENTS_KEY   = 'ccs_students_v1';
const ATTENDANCE_KEY = 'ccs_attendance_v1';
const PAGE_SIZE      = 10;
const SCAN_COOLDOWN  = 3000; // ms between scans

// ─── STATE ───────────────────────────────────────────
let currentPage      = 1;
let currentQRStudent = null;
let selectedSection  = null;

let videoStream      = null;
let scanAnimFrame    = null;
let isCameraOpen     = false;
let lastScanAt       = 0;

// ─── STORAGE ─────────────────────────────────────────
function getStudents()    { try { return JSON.parse(localStorage.getItem(STUDENTS_KEY))   || []; } catch { return []; } }
function saveStudents(a)  { localStorage.setItem(STUDENTS_KEY,   JSON.stringify(a)); }
function getAttendance()  { try { return JSON.parse(localStorage.getItem(ATTENDANCE_KEY)) || []; } catch { return []; } }
function saveAttendance(a){ localStorage.setItem(ATTENDANCE_KEY, JSON.stringify(a)); }

// ─── DATE HELPERS ─────────────────────────────────────
function todayStr()      { return new Date().toISOString().split('T')[0]; }
function nowTimeStr()    { return new Date().toLocaleTimeString('en-PH',{hour:'2-digit',minute:'2-digit'}); }
function monthStr()      { const d=new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`; }
function fmtDate(ds) {
  if (!ds) return '—';
  const d = new Date(ds + 'T00:00:00');
  return d.toLocaleDateString('en-PH',{month:'short',day:'numeric',year:'numeric'});
}

// ─── ATTENDANCE HELPERS ───────────────────────────────
function absentsThisMonth(sid) {
  return getAttendance().filter(r => r.studentId===sid && r.status==='absent' && r.date.startsWith(monthStr())).length;
}
function lastSeen(sid) {
  const recs = getAttendance()
    .filter(r => r.studentId===sid && r.status==='present')
    .sort((a,b) => b.date.localeCompare(a.date));
  if (!recs.length) return '—';
  return `${fmtDate(recs[0].date)} ${recs[0].time||''}`.trim();
}
function isPresentToday(sid) {
  return getAttendance().some(r => r.studentId===sid && r.date===todayStr() && r.status==='present');
}
function recordAttendance(sid) {
  const today = todayStr();
  const all   = getAttendance();
  if (all.find(r => r.studentId===sid && r.date===today)) return false; // already recorded
  all.push({ id:`${Date.now()}-${Math.random().toString(36).slice(2)}`, studentId:sid, date:today, time:nowTimeStr(), status:'present' });
  saveAttendance(all);
  return true;
}
function statusForDate(sid, dateStr) {
  const r = getAttendance().find(r => r.studentId===sid && r.date===dateStr);
  return r ? { status:r.status, time:r.time||'' } : { status:'absent', time:'' };
}
function getSections() {
  return [...new Set(getStudents().map(s=>s.section).filter(Boolean))].sort();
}

// ─── TOAST ────────────────────────────────────────────
let toastTimer = null;
function showToast(msg, type='info') {
  const el = document.getElementById('toast');
  const colors = { success:'var(--green)', error:'var(--red)', info:'var(--cyan)' };
  el.textContent   = msg;
  el.style.color   = colors[type] || colors.info;
  el.style.borderColor = colors[type] || colors.info;
  el.style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.style.display='none', 3200);
}

// ─── MODAL ────────────────────────────────────────────
let modalCb = null;
function showModal(title, msg, cb) {
  document.getElementById('modalTitle').textContent   = title;
  document.getElementById('modalMessage').textContent = msg;
  document.getElementById('modal').style.display      = 'flex';
  modalCb = cb;
}
function closeModal() {
  document.getElementById('modal').style.display = 'none';
  modalCb = null;
}

// ─── TABS ─────────────────────────────────────────────
function initTabs() {
  document.querySelectorAll('.tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
      const id = 'tab-' + btn.dataset.tab;
      document.getElementById(id).classList.add('active');
      if (btn.dataset.tab === 'monitoring') { updateSectionFilter(); renderMonitoringTable(); }
      if (btn.dataset.tab === 'reports')    renderSectionButtons();
    });
  });

  document.querySelectorAll('.rtab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.rtab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.rtab-content').forEach(c => { c.classList.remove('active'); c.style.display='none'; });
      btn.classList.add('active');
      const el = document.getElementById('rtab-' + btn.dataset.rtab);
      el.style.display = 'block';
      el.classList.add('active');
      if (btn.dataset.rtab === 'bysection') renderSectionButtons();
    });
  });
}

// ─── CLOCK ────────────────────────────────────────────
function startClock() {
  const el = document.getElementById('currentDateTime');
  const tick = () => el.textContent = new Date().toLocaleString('en-PH',{weekday:'short',month:'short',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  tick(); setInterval(tick, 1000);
}

// ─── REGISTER & QR GENERATION ────────────────────────
function generateQR() {
  const name    = document.getElementById('name').value.trim();
  const roll    = document.getElementById('roll').value.trim();
  const grade   = document.getElementById('grade').value.trim();
  const section = document.getElementById('section').value.trim();
  const errEl   = document.getElementById('formError');

  if (!name || !roll || !grade || !section) {
    errEl.textContent = '⚠ Please fill in all fields.';
    errEl.style.display = 'block'; return;
  }
  errEl.style.display = 'none';
  const students = getStudents();
  if (students.find(s => s.roll.toLowerCase() === roll.toLowerCase())) {
    errEl.textContent = `⚠ Roll/ID "${roll}" is already registered.`;
    errEl.style.display = 'block'; return;
  }

  const student = { id:`STU-${Date.now()}`, name, roll, grade, section };
  students.push(student);
  saveStudents(students);
  currentQRStudent = student;

  // Show QR card
  document.getElementById('qrDisplayContainer').style.display = 'block';
  document.getElementById('userInfo').innerHTML = `<strong>${name}</strong><br>ID: ${roll} &nbsp;|&nbsp; ${grade} &nbsp;|&nbsp; ${section}`;

  const qrDiv = document.getElementById('qrcode');
  qrDiv.innerHTML = '';
  new QRCode(qrDiv, {
    text: `student:${student.id}`,
    width: 200, height: 200,
    colorDark: '#000000', colorLight: '#ffffff',
    correctLevel: QRCode.CorrectLevel.H
  });

  ['name','roll','grade','section'].forEach(id => document.getElementById(id).value = '');
  renderStudentList();
  updateSectionFilter();
  showToast(`${name} registered!`, 'success');
}

// ─── DOWNLOAD QR ──────────────────────────────────────
function downloadQR() {
  if (!currentQRStudent) return;

  // Get the QR canvas or img generated by qrcodejs
  const qrBox    = document.getElementById('qrcode');
  const qrCanvas = qrBox.querySelector('canvas');
  const qrImg    = qrBox.querySelector('img');

  const qrSize   = 220;
  const padX     = 32;
  const padY     = 28;
  const infoH    = 80;  // space for text above QR
  const footerH  = 36;  // space for hint below QR
  const W        = qrSize + padX * 2;
  const H        = qrSize + infoH + footerH + padY * 2;

  const out = document.createElement('canvas');
  out.width  = W;
  out.height = H;
  const ctx  = out.getContext('2d');

  // Background
  ctx.fillStyle = '#010b1a';
  ctx.fillRect(0, 0, W, H);

  // Border glow rect
  ctx.strokeStyle = 'rgba(0,180,255,0.5)';
  ctx.lineWidth   = 2;
  ctx.roundRect(8, 8, W - 16, H - 16, 12);
  ctx.stroke();

  // Student name
  const s = currentQRStudent;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#00d4ff';
  ctx.font      = 'bold 16px Orbitron, monospace';
  ctx.fillText(s.name, W / 2, padY + 22);

  // Student info line
  ctx.fillStyle = 'rgba(200,230,255,0.75)';
  ctx.font      = '13px Rajdhani, sans-serif';
  ctx.fillText(`ID: ${s.roll}  |  ${s.grade}  |  ${s.section}`, W / 2, padY + 44);

  // White box behind QR
  const qrX = padX;
  const qrY = padY + infoH;
  ctx.fillStyle = '#ffffff';
  ctx.roundRect(qrX - 6, qrY - 6, qrSize + 12, qrSize + 12, 8);
  ctx.fill();

  // Draw QR
  const drawAndSave = (source) => {
    ctx.drawImage(source, qrX, qrY, qrSize, qrSize);

    // Footer hint
    ctx.fillStyle = 'rgba(106,159,192,0.8)';
    ctx.font      = '11px Rajdhani, sans-serif';
    ctx.fillText('Scan to record attendance', W / 2, qrY + qrSize + 22);

    const a    = document.createElement('a');
    a.href     = out.toDataURL('image/png');
    a.download = `QR-${s.roll}-${s.name.replace(/\s+/g, '_')}.png`;
    a.click();
    showToast('QR Code downloaded!', 'success');
  };

  if (qrCanvas) {
    drawAndSave(qrCanvas);
  } else if (qrImg) {
    // qrcodejs sometimes generates an img; wait for it to load
    if (qrImg.complete) {
      drawAndSave(qrImg);
    } else {
      qrImg.onload = () => drawAndSave(qrImg);
    }
  } else {
    showToast('QR not ready yet. Please wait a moment.', 'error');
  }
}

// ─── STUDENT LIST ─────────────────────────────────────
function renderStudentList() {
  const q = (document.getElementById('studentSearch')?.value||'').toLowerCase();
  const students = getStudents().filter(s =>
    !q || s.name.toLowerCase().includes(q) || s.roll.toLowerCase().includes(q)
  );
  document.getElementById('studentCount').textContent = getStudents().length;
  const tbody  = document.getElementById('studentListBody');
  const noMsg  = document.getElementById('noStudentsMsg');
  if (!students.length) { tbody.innerHTML=''; noMsg.style.display='block'; return; }
  noMsg.style.display = 'none';
  tbody.innerHTML = students.map(s => `
    <tr>
      <td><code style="color:var(--cyan);font-size:13px;">${s.roll}</code></td>
      <td style="font-weight:600;">${s.name}</td>
      <td>${s.grade}</td>
      <td><span class="badge badge-section">${s.section}</span></td>
      <td>
        <button class="btn-icon btn-secondary" onclick="showStudentQR('${s.id}')" title="Show QR">🔲 QR</button>
        <button class="btn-icon btn-danger"    onclick="deleteStudent('${s.id}')"  title="Delete" style="margin-left:4px;">🗑</button>
      </td>
    </tr>`).join('');
}

function showStudentQR(sid) {
  const s = getStudents().find(st => st.id===sid); if (!s) return;
  currentQRStudent = s;
  document.getElementById('qrDisplayContainer').style.display='block';
  document.getElementById('userInfo').innerHTML = `<strong>${s.name}</strong><br>ID: ${s.roll} &nbsp;|&nbsp; ${s.grade} &nbsp;|&nbsp; ${s.section}`;
  const qrDiv = document.getElementById('qrcode');
  qrDiv.innerHTML='';
  new QRCode(qrDiv,{text:`student:${s.id}`,width:200,height:200,colorDark:'#000',colorLight:'#fff',correctLevel:QRCode.CorrectLevel.H});
  document.getElementById('qrDisplayContainer').scrollIntoView({behavior:'smooth',block:'nearest'});
}

function deleteStudent(sid) {
  const s = getStudents().find(st=>st.id===sid); if (!s) return;
  showModal('Delete Student', `Remove ${s.name} (${s.roll})? This also deletes their attendance records.`, () => {
    saveStudents(getStudents().filter(st=>st.id!==sid));
    saveAttendance(getAttendance().filter(r=>r.studentId!==sid));
    renderStudentList(); updateSectionFilter(); renderMonitoringTable();
    showToast(`${s.name} removed.`, 'info');
  });
}

// ─── CAMERA SCANNER (getUserMedia + jsQR) ─────────────
function openCamera() {
  if (isCameraOpen) return;
  const constraints = { video:{ facingMode:{ ideal:'environment' }, width:{ ideal:640 }, height:{ ideal:480 } } };
  navigator.mediaDevices.getUserMedia(constraints)
    .then(stream => {
      videoStream = stream;
      const video = document.getElementById('scanVideo');
      video.srcObject = stream;
      video.play();
      video.onloadedmetadata = () => {
        isCameraOpen = true;
        document.getElementById('openCameraBtn').style.display  = 'none';
        document.getElementById('closeCameraBtn').style.display = 'inline-block';
        document.getElementById('readerBox').classList.add('active');
        document.getElementById('scanStatus').style.display = 'block';
        // Add corner frame spans
        const frame = document.querySelector('.scan-frame');
        if (!frame.querySelector('span')) {
          const sp = document.createElement('span');
          const line = document.createElement('div');
          line.className = 'line';
          frame.appendChild(sp);
          frame.appendChild(line);
        }
        tickScan();
      };
    })
    .catch(err => {
      let msg = 'Camera error.';
      if (err.name === 'NotAllowedError')  msg = '⚠ Camera permission denied. Please allow camera access.';
      if (err.name === 'NotFoundError')    msg = '⚠ No camera found on this device.';
      if (err.name === 'NotReadableError') msg = '⚠ Camera is in use by another app.';
      showScanResult(msg, 'error');
    });
}

function closeCamera() {
  if (!isCameraOpen) return;
  if (scanAnimFrame) cancelAnimationFrame(scanAnimFrame);
  if (videoStream)   videoStream.getTracks().forEach(t => t.stop());
  const video = document.getElementById('scanVideo');
  video.srcObject = null;
  videoStream  = null;
  scanAnimFrame = null;
  isCameraOpen = false;
  document.getElementById('openCameraBtn').style.display  = 'inline-block';
  document.getElementById('closeCameraBtn').style.display = 'none';
  document.getElementById('readerBox').classList.remove('active');
  document.getElementById('scanStatus').style.display = 'none';
}

function tickScan() {
  const video  = document.getElementById('scanVideo');
  const canvas = document.getElementById('scanCanvas');
  if (!isCameraOpen) return;
  if (video.readyState === HTMLMediaElement.HAVE_ENOUGH_DATA) {
    canvas.width  = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const result  = jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts:'dontInvert' });
    if (result && result.data && Date.now() - lastScanAt > SCAN_COOLDOWN) {
      lastScanAt = Date.now();
      onScanSuccess(result.data);
    }
  }
  scanAnimFrame = requestAnimationFrame(tickScan);
}

function onScanSuccess(text) {
  if (!text.startsWith('student:')) {
    showScanResult('⚠ Invalid QR — not a student code.', 'error'); return;
  }
  const sid = text.replace('student:', '');
  const s   = getStudents().find(st => st.id===sid);
  if (!s) { showScanResult('⚠ Student not found in this system.', 'error'); return; }

  const recorded = recordAttendance(sid);
  if (recorded) {
    showScanResult(`✔ PRESENT\n${s.name}\n${s.section}  |  ${nowTimeStr()}`, 'success');
    showToast(`${s.name} — Present! ✔`, 'success');
  } else {
    showScanResult(`ℹ Already recorded today\n${s.name} — ${s.section}`, 'info');
  }
  renderMonitoringTable();
}

function showScanResult(msg, type) {
  const el = document.getElementById('scanResult');
  el.textContent = msg;
  el.className   = `scan-result ${type}`;
  el.style.display = 'block';
  setTimeout(() => el.style.display='none', 5000);
}

function recordManual() {
  const val = document.getElementById('manualId').value.trim();
  if (!val) return;
  const s = getStudents().find(st => st.roll.toLowerCase()===val.toLowerCase() || st.id.toLowerCase()===val.toLowerCase());
  if (!s) { showScanResult(`⚠ No student with ID: ${val}`, 'error'); return; }
  const ok = recordAttendance(s.id);
  if (ok) {
    showScanResult(`✔ PRESENT\n${s.name} — ${s.section}  |  ${nowTimeStr()}`, 'success');
    showToast(`${s.name} — Present! ✔`, 'success');
  } else {
    showScanResult(`ℹ ${s.name} already recorded today.`, 'info');
  }
  document.getElementById('manualId').value = '';
  renderMonitoringTable();
}

// ─── MONITORING TABLE ─────────────────────────────────
function updateSectionFilter() {
  const sel = document.getElementById('filterSection'); if (!sel) return;
  const cur = sel.value;
  sel.innerHTML = '<option value="">All Sections</option>' +
    getSections().map(s=>`<option value="${s}" ${s===cur?'selected':''}>${s}</option>`).join('');
}

function renderMonitoringTable() {
  const secF = document.getElementById('filterSection')?.value || '';
  const stF  = document.getElementById('filterStatus')?.value  || '';
  let students = getStudents();
  if (secF) students = students.filter(s => s.section===secF);
  if (stF==='present') students = students.filter(s => isPresentToday(s.id));
  if (stF==='absent')  students = students.filter(s => !isPresentToday(s.id));

  // Summary
  const all = getStudents().filter(s => !secF || s.section===secF);
  const presentCount = all.filter(s => isPresentToday(s.id)).length;
  const absentCount  = all.length - presentCount;
  const sumEl = document.getElementById('summaryRow');
  if (all.length) {
    sumEl.style.display = 'flex';
    sumEl.innerHTML = `
      <span class="summary-chip chip-total">Total: ${all.length}</span>
      <span class="summary-chip chip-present">Present: ${presentCount}</span>
      <span class="summary-chip chip-absent">Absent: ${absentCount}</span>`;
  } else { sumEl.style.display = 'none'; }

  const total = students.length;
  const totalPages = Math.max(1, Math.ceil(total/PAGE_SIZE));
  if (currentPage > totalPages) currentPage = 1;
  const paged = students.slice((currentPage-1)*PAGE_SIZE, currentPage*PAGE_SIZE);

  const tbody  = document.getElementById('attendanceBody');
  const emptyEl= document.getElementById('monitoringEmpty');
  if (!paged.length) { tbody.innerHTML=''; emptyEl.style.display='block'; }
  else {
    emptyEl.style.display = 'none';
    tbody.innerHTML = paged.map(s => {
      const present = isPresentToday(s.id);
      const absents = absentsThisMonth(s.id);
      const ls      = lastSeen(s.id);
      const badge   = present ? '<span class="badge badge-present">Present</span>' : '<span class="badge badge-absent">Absent</span>';
      const abBadge = absents >= 3 ? `<span class="badge badge-warn">${absents}</span>` : `<span style="color:var(--text-dim);">${absents}</span>`;
      return `<tr class="${present?'row-present':'row-absent'}">
        <td><code style="color:var(--cyan);font-size:13px;">${s.roll}</code></td>
        <td style="font-weight:600;">${s.name}</td>
        <td>${s.grade}</td>
        <td><span class="badge badge-section">${s.section}</span></td>
        <td>${abBadge}</td>
        <td style="color:var(--text-dim);font-size:13px;">${ls}</td>
        <td>${badge}</td>
      </tr>`;
    }).join('');
  }
  renderPagination(totalPages);
}

function renderPagination(pages) {
  const el = document.getElementById('pagination');
  if (pages <= 1) { el.innerHTML=''; return; }
  el.innerHTML = Array.from({length:pages},(_,i)=>i+1)
    .map(i=>`<button class="page-btn ${i===currentPage?'active':''}" onclick="goPage(${i})">${i}</button>`).join('');
}
function goPage(n) { currentPage=n; renderMonitoringTable(); }

function confirmReset() {
  showModal('Reset Today\'s Session',
    'Delete all attendance records for TODAY? Students will appear as absent again.',
    () => {
      saveAttendance(getAttendance().filter(r=>r.date!==todayStr()));
      renderMonitoringTable();
      showToast('Today\'s session has been reset.', 'info');
    });
}

// ─── DATE REPORT ──────────────────────────────────────
function generateDateReport() {
  const date = document.getElementById('datePicker').value;
  if (!date) { showToast('Please select a date.','error'); return; }
  const students = getStudents();
  const tbody    = document.getElementById('checkDateResults');
  const emptyEl  = document.getElementById('dateReportEmpty');
  const sumEl    = document.getElementById('dateReportSummary');
  if (!students.length) { tbody.innerHTML=''; emptyEl.style.display='block'; sumEl.style.display='none'; return; }
  emptyEl.style.display='none';
  const presentN = students.filter(s => statusForDate(s.id,date).status==='present').length;
  sumEl.style.display='flex';
  sumEl.innerHTML=`<span class="summary-chip chip-total">Total: ${students.length}</span>
    <span class="summary-chip chip-present">Present: ${presentN}</span>
    <span class="summary-chip chip-absent">Absent: ${students.length-presentN}</span>`;
  tbody.innerHTML = students.map(s => {
    const {status,time} = statusForDate(s.id,date);
    const badge = status==='present'?'<span class="badge badge-present">Present</span>':'<span class="badge badge-absent">Absent</span>';
    return `<tr class="${status==='present'?'row-present':'row-absent'}">
      <td><code style="color:var(--cyan);font-size:13px;">${s.roll}</code></td>
      <td style="font-weight:600;">${s.name}</td><td>${s.grade}</td>
      <td><span class="badge badge-section">${s.section}</span></td>
      <td>${badge}</td><td style="color:var(--text-dim);">${time||'—'}</td>
    </tr>`;
  }).join('');
}

// ─── SECTION REPORT ───────────────────────────────────
function renderSectionButtons() {
  const sections = getSections();
  const el = document.getElementById('sectionButtons'); if (!el) return;
  if (!sections.length) { el.innerHTML='<span style="color:var(--text-dim);font-size:13px;">No sections yet.</span>'; return; }
  el.innerHTML = sections.map(sec =>
    `<button class="section-btn ${sec===selectedSection?'active':''}" onclick="selectSection('${sec}')">🏫 ${sec}</button>`
  ).join('');
}

function selectSection(sec) {
  selectedSection = sec;
  renderSectionButtons();
  document.getElementById('selectedSectionTitle').textContent = '🏫 ' + sec;
  document.getElementById('sectionDetailContainer').style.display = 'block';
  const picker = document.getElementById('sectionDatePicker');
  if (!picker.value) picker.value = todayStr();
  loadSectionByDate();
}

function loadSectionByDate() {
  if (!selectedSection) return;
  const date     = document.getElementById('sectionDatePicker').value; if (!date) return;
  const students = getStudents().filter(s => s.section===selectedSection);
  const tbody    = document.getElementById('sectionDateResults');
  const sumEl    = document.getElementById('sectionSummary');
  if (!students.length) {
    tbody.innerHTML='<tr><td colspan="6" class="empty-msg">No students in this section.</td></tr>';
    sumEl.style.display='none'; return;
  }
  const presentN = students.filter(s=>statusForDate(s.id,date).status==='present').length;
  sumEl.style.display='flex';
  sumEl.innerHTML=`<span class="summary-chip chip-total">Total: ${students.length}</span>
    <span class="summary-chip chip-present">Present: ${presentN}</span>
    <span class="summary-chip chip-absent">Absent: ${students.length-presentN}</span>`;
  tbody.innerHTML = students.map(s => {
    const {status,time}=statusForDate(s.id,date);
    const badge=status==='present'?'<span class="badge badge-present">Present</span>':'<span class="badge badge-absent">Absent</span>';
    return `<tr class="${status==='present'?'row-present':'row-absent'}">
      <td><code style="color:var(--cyan);font-size:13px;">${s.roll}</code></td>
      <td style="font-weight:600;">${s.name}</td><td>${s.grade}</td>
      <td><span class="badge badge-section">${s.section}</span></td>
      <td>${badge}</td><td style="color:var(--text-dim);">${time||'—'}</td>
    </tr>`;
  }).join('');
}

// ─── UPLOAD QR IMAGE ──────────────────────────────────
function initUploadZone() {
  const zone    = document.getElementById('uploadZone');
  const fileIn  = document.getElementById('qrFileInput');

  // Click to select file
  fileIn.addEventListener('change', e => {
    if (e.target.files && e.target.files[0]) processUploadedQR(e.target.files[0]);
  });

  // Drag & drop
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', ()  => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', e => {
    e.preventDefault();
    zone.classList.remove('drag-over');
    const file = e.dataTransfer?.files?.[0];
    if (file && file.type.startsWith('image/')) processUploadedQR(file);
    else showScanResult('⚠ Please drop an image file.', 'error');
  });
}

function processUploadedQR(file) {
  const reader = new FileReader();
  reader.onload = ev => {
    const src = ev.target.result;
    // Show preview
    document.getElementById('uploadedImg').src = src;
    document.getElementById('uploadPreview').style.display = 'flex';
    document.getElementById('uploadZone').style.display = 'none';

    // Decode via canvas + jsQR
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width  = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const result  = jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts:'attemptBoth' });
      if (result && result.data) {
        onScanSuccess(result.data);
      } else {
        showScanResult('⚠ No QR code detected in the image. Try a clearer photo.', 'error');
      }
    };
    img.src = src;
  };
  reader.readAsDataURL(file);
  // Reset file input so same file can be re-selected
  document.getElementById('qrFileInput').value = '';
}

function clearUpload() {
  document.getElementById('uploadPreview').style.display = 'none';
  document.getElementById('uploadZone').style.display = 'block';
  document.getElementById('uploadedImg').src = '';
  document.getElementById('scanResult').style.display = 'none';
}

// ─── EXPORT STUDENTS TO CSV ───────────────────────────
function exportStudentsCSV() {
  const students = getStudents();
  if (!students.length) { showToast('No students to export.', 'error'); return; }
  const header = 'name,roll,grade,section';
  const rows   = students.map(s =>
    [s.name, s.roll, s.grade, s.section]
      .map(v => `"${String(v).replace(/"/g,'""')}"`)
      .join(',')
  );
  const csv  = [header, ...rows].join('\r\n');
  const blob = new Blob([csv], { type:'text/csv' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = `students-${todayStr()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  showToast(`Exported ${students.length} students to CSV.`, 'success');
}

// ─── IMPORT STUDENTS FROM CSV ─────────────────────────
function initCSVImport() {
  document.getElementById('csvFileInput').addEventListener('change', e => {
    const file = e.target.files?.[0]; if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      const text = ev.target.result;
      const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      const existing = getStudents();
      let added = 0, skipped = 0, errors = 0;

      for (const line of lines) {
        // Skip header row if present
        if (/^name[,;]/i.test(line)) continue;

        // Parse CSV row (handles quoted fields)
        const cols = parseCSVRow(line);
        if (cols.length < 4) { errors++; continue; }

        const [name, roll, grade, section] = cols.map(c => c.trim());
        if (!name || !roll || !grade || !section) { errors++; continue; }

        // Skip duplicates
        if (existing.find(s => s.roll.toLowerCase() === roll.toLowerCase())) { skipped++; continue; }

        existing.push({ id:`STU-${Date.now()}-${Math.random().toString(36).slice(2)}`, name, roll, grade, section });
        added++;
      }

      saveStudents(existing);
      renderStudentList();
      updateSectionFilter();

      let msg = `Imported ${added} student${added!==1?'s':''}.`;
      if (skipped) msg += ` ${skipped} skipped (duplicate ID).`;
      if (errors)  msg += ` ${errors} row${errors!==1?'s':''} had errors.`;
      showToast(msg, added > 0 ? 'success' : 'error');
    };
    reader.readAsText(file);
    e.target.value = ''; // reset so same file can be re-imported
  });
}

function parseCSVRow(row) {
  const cols = []; let cur = ''; let inQ = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (ch === '"') {
      if (inQ && row[i+1] === '"') { cur += '"'; i++; }
      else inQ = !inQ;
    } else if ((ch === ',' || ch === ';') && !inQ) {
      cols.push(cur); cur = '';
    } else { cur += ch; }
  }
  cols.push(cur);
  return cols;
}

// ─── INIT ─────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  initTabs();
  startClock();
  renderStudentList();
  updateSectionFilter();
  renderMonitoringTable();

  const today = todayStr();
  document.getElementById('datePicker').value       = today;
  document.getElementById('sectionDatePicker').value = today;

  document.getElementById('generateBtn').addEventListener('click', generateQR);
  document.getElementById('downloadQrBtn').addEventListener('click', downloadQR);
  document.getElementById('openCameraBtn').addEventListener('click', openCamera);
  document.getElementById('closeCameraBtn').addEventListener('click', closeCamera);
  document.getElementById('manualBtn').addEventListener('click', recordManual);
  document.getElementById('manualId').addEventListener('keydown', e => { if (e.key==='Enter') recordManual(); });

  initUploadZone();
  initCSVImport();

  document.getElementById('filterSection').addEventListener('change', () => { currentPage=1; renderMonitoringTable(); });
  document.getElementById('filterStatus').addEventListener('change',  () => { currentPage=1; renderMonitoringTable(); });
  document.getElementById('studentSearch').addEventListener('input', renderStudentList);

  document.getElementById('modalConfirm').addEventListener('click', () => {
    if (typeof modalCb==='function') modalCb();
    closeModal();
  });
  document.getElementById('modal').addEventListener('click', e => {
    if (e.target === document.getElementById('modal')) closeModal();
  });
});
