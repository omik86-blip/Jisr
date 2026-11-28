/**
 * «جسر» — نظام متابعة للمراكز التعليمية (بين المركز والبيت، كل يوم)
 * خادم Google Apps Script — الإصدار 3.0 (مبني على نظام الحلقات 2.1)
 *
 * ملف واحد لكل (قسم × دفعة). خطوات التشغيل:
 *  1) عدّل CONFIG بالأسفل (القسم والدفعة).
 *  2) شغّل الدالة setup مرة واحدة من المحرر، واحفظ رمز المدير الذي يظهر في «سجل التنفيذ».
 *     (عند التحديث من إصدار سابق: شغّل setup أيضاً، فهي لا تمسح شيئاً وتضيف الأعمدة الجديدة والمؤقّتات)
 *  3) انشر: نشر ← نشر جديد ← تطبيق ويب | التنفيذ بصفتي | الوصول: أي شخص
 *
 * جديد 2.0: كلمات المرور لكل الحسابات (كلمة مرور المدير الأولية 11223344، ويُلزم بتغييرها)،
 * حساب «مشرف عام» للاطلاع على ملخص القسم، وإشعارات الجوال (Web Push).
 * جديد 2.1: أرشفة تلقائية للسجلات القديمة، ونسخة احتياطية أسبوعية في Drive، وتقويم العطل،
 * وتقوية كلمات المرور، وإرسال الإشعارات على دفعات.
 * جديد 3.0 (جسر): متابعة الرسوم (شهري أو فصلي أو بالحصة لكل طالب)، ودور «محاسب»،
 * وتذكير أولياء الأمور بالمتأخر عبر إشعار التطبيق، مع رابط واتساب جاهز للإدارة.
 */

const CONFIG = {
  section: 'boys',            // 'boys' للبنين أو 'girls' للبنات
  batch: 'دفعة 2026',
  centerName: 'اسم المركز'   // يُغيَّر لاحقاً من إعدادات التطبيق
};

const SERVER_VERSION = '3.0';
// مفتاح إشعارات مشترك بين ملفات المركز الواحد (اختياري). فارغ = يولَّد مفتاح خاص لكل ملف عند التهيئة.
// لا تكتب هنا مفتاحاً خاصاً في المستودع: ضعه في خصائص السكربت مباشرة إن احتجت مفتاحاً مشتركاً.
const SHARED_VAPID = { d: '', pub: '' };
const SCHEMA_VERSION = 3;
const TZ = 'Asia/Qatar';
const APP_URL = 'https://omik86-blip.github.io/jisr/';
const DEFAULT_DIRECTOR_PASS = '11223344';
const PAGE_LIMIT = 3000;
const HISTORY_MAX_IDS = 60;
const STUDENT_CACHE_SECONDS = 21600;
const PARENT_HIDDEN_ATTENDANCE = { draft: 1 };
const DONE_ATT = { present: 1, absent: 1, excused: 1, no_recitation: 1, trip: 1, competition: 1 };
const MAX_TEXT = 500;
const ARCHIVE_AFTER_DAYS = 150;   // السجلات المنجزة الأقدم من ذلك تُرحَّل لملف الأرشيف
const ARCHIVE_MAX_ROWS = 380000;  // ملف أرشيف جديد قبل بلوغ حد الخلايا في Google Sheets
const BACKUPS_KEEP = 8;           // عدد النسخ الاحتياطية الأسبوعية المحفوظة
const PUSH_BATCH = 25;            // إشعارات لكل دفعة (حتى لا تزدحم الطلبات على الخادم)
const PUSH_GAP_MS = 2500;
const FEE_PLANS = { monthly: 'شهري', term: 'فصلي', session: 'بالحصة' };
const FEE_REMIND_DEFAULT_DAYS = 7;  // لا يُذكَّر وليّ الأمر نفسه أكثر من مرة خلال هذه المدة

// الأعمدة الجديدة تُضاف دائماً في آخر الورقة حتى لا تتأثر البيانات القديمة
const SHEETS = {
  Staff:    ['id', 'name', 'phone', 'role', 'tokenHash', 'active', 'lastSyncAt', 'updatedAt', 'serverAt', 'deleted', 'passHash'],
  Halaqat:  ['id', 'name', 'period', 'sheikhId', 'capacity', 'levelId', 'updatedAt', 'serverAt', 'deleted'],
  Students: ['id', 'name', 'dob', 'guardianName', 'guardianPhone', 'halaqaId', 'levelId', 'stageId', 'status', 'accessHash', 'updatedAt', 'serverAt', 'deleted', 'parentPassHash',
             'feePlan', 'feeAmount', 'feeStart'],
  Entries:  ['id', 'studentId', 'date', 'attendance', 'errorType', 'noteInternal', 'noteParent',
             'nmRange', 'nmLines', 'nmMistakes', 'nmGrade',
             'rrRange', 'rrPages', 'rrMistakes', 'rrGrade',
             'orRange', 'orPages', 'orMistakes', 'orGrade', 'orStop',
             'updatedAt', 'serverAt', 'deleted'],
  Exams:    ['id', 'studentId', 'title', 'date', 'range', 'status', 'score', 'grade', 'examiner', 'note', 'updatedAt', 'serverAt', 'deleted'],
  Waitlist: ['id', 'name', 'dob', 'guardianName', 'phone', 'period', 'levelId', 'date', 'note', 'status', 'updatedAt', 'serverAt', 'deleted'],
  // دفعات الرسوم: period اختياري للعرض (مثل 2026-11 أو «الفصل الأول»)، والرصيد يُحسب من مجموع المدفوع
  Payments: ['id', 'studentId', 'amount', 'date', 'period', 'method', 'note', 'recordedBy', 'updatedAt', 'serverAt', 'deleted']
};
const PUSH_HEADERS = ['id', 'role', 'ownerId', 'endpoint', 'createdAt', 'lastOkAt', 'fails', 'deleted'];

const NUMERIC = {
  active: 1, lastSyncAt: 1, updatedAt: 1, serverAt: 1, deleted: 1, capacity: 1,
  nmLines: 1, nmMistakes: 1, nmGrade: 1, rrPages: 1, rrMistakes: 1, rrGrade: 1,
  orPages: 1, orMistakes: 1, orGrade: 1, score: 1, feeAmount: 1, amount: 1
};
const SERVER_FIELDS = { tokenHash: 1, accessHash: 1, lastSyncAt: 1, serverAt: 1, passHash: 1, parentPassHash: 1, recordedBy: 1 };
const HIDDEN_FIELDS = { tokenHash: 1, accessHash: 1, passHash: 1, parentPassHash: 1 };

const WRITE_RIGHTS = {
  director:   { Staff: 1, Halaqat: 1, Students: 1, Entries: 1, Exams: 1, Waitlist: 1, Payments: 1 },
  accountant: { Payments: 1 },
  supervisor: { Exams: 1 },
  sheikh:     { Entries: 1 },
  viewer:     {}
};
// عمليات يُسمح بها لكل دور
const ROLE_ACTIONS = {
  director:   '*',
  supervisor: { ping: 1, login: 1, setPassword: 1, pull: 1, push: 1, history: 1, syncStatus: 1, summary: 1, pushKey: 1, pushSubscribe: 1, pushUnsubscribe: 1, pushTest: 1 },
  sheikh:     { ping: 1, login: 1, setPassword: 1, pull: 1, push: 1, history: 1, pushKey: 1, pushSubscribe: 1, pushUnsubscribe: 1, pushTest: 1 },
  accountant: { ping: 1, login: 1, setPassword: 1, pull: 1, push: 1, fees: 1, pushKey: 1, pushSubscribe: 1, pushUnsubscribe: 1, pushTest: 1 },
  viewer:     { ping: 1, login: 1, setPassword: 1, summary: 1, pushKey: 1, pushSubscribe: 1, pushUnsubscribe: 1, pushTest: 1 },
  student:    { ping: 1, login: 1, setPassword: 1, studentView: 1, pushKey: 1, pushSubscribe: 1, pushUnsubscribe: 1, pushTest: 1 }
};
// عمليات لا تحتاج كلمة المرور (للتحقق والدخول)
const OPEN_ACTIONS = { ping: 1, login: 1 };

const SETTINGS_PUBLIC = ['section', 'batch', 'centerName', 'status', 'targetGoal', 'absentPolicy', 'schemaVersion', 'holidays',
  'terms', 'currency', 'feeRemindDays', 'feeReminders', 'centerPhone'];
const SETTINGS_EDITABLE = { centerName: 1, status: 1, targetGoal: 1, absentPolicy: 1, holidays: 1,
  terms: 1, currency: 1, feeRemindDays: 1, feeReminders: 1, centerPhone: 1 };

const SURAH_NAMES = 'الفاتحة,البقرة,آل عمران,النساء,المائدة,الأنعام,الأعراف,الأنفال,التوبة,يونس,هود,يوسف,الرعد,إبراهيم,الحجر,النحل,الإسراء,الكهف,مريم,طه,الأنبياء,الحج,المؤمنون,النور,الفرقان,الشعراء,النمل,القصص,العنكبوت,الروم,لقمان,السجدة,الأحزاب,سبأ,فاطر,يس,الصافات,ص,الزمر,غافر,فصلت,الشورى,الزخرف,الدخان,الجاثية,الأحقاف,محمد,الفتح,الحجرات,ق,الذاريات,الطور,النجم,القمر,الرحمن,الواقعة,الحديد,المجادلة,الحشر,الممتحنة,الصف,الجمعة,المنافقون,التغابن,الطلاق,التحريم,الملك,القلم,الحاقة,المعارج,نوح,الجن,المزمل,المدثر,القيامة,الإنسان,المرسلات,النبأ,النازعات,عبس,التكوير,الانفطار,المطففين,الانشقاق,البروج,الطارق,الأعلى,الغاشية,الفجر,البلد,الشمس,الليل,الضحى,الشرح,التين,العلق,القدر,البينة,الزلزلة,العاديات,القارعة,التكاثر,العصر,الهمزة,الفيل,قريش,الماعون,الكوثر,الكافرون,النصر,المسد,الإخلاص,الفلق,الناس'.split(',');
const WEEKDAYS_AR = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

/* ============================== نقاط الدخول ============================== */

function doGet() {
  const s = readSettings_();
  return json_({ ok: true, service: 'jisr', version: SERVER_VERSION, section: s.section || '', batch: s.batch || '', status: s.status || '', schemaVersion: SCHEMA_VERSION });
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'BAD_JSON' });
  }
  try {
    if (body.action === 'pushInbox') return json_(pushInbox_(body)); // يطلبه عامل الخدمة دون رمز
    const ctx = auth_(body.token);
    if (!ctx) return json_({ ok: false, error: 'UNAUTHORIZED' });
    const allowed = ROLE_ACTIONS[ctx.role];
    if (allowed !== '*' && !(allowed && allowed[body.action])) return json_({ ok: false, error: 'FORBIDDEN' });
    if (ctx.passHash && !OPEN_ACTIONS[body.action] && !skOk_(body, ctx.passHash)) {
      return json_({ ok: false, error: 'PASSWORD_REQUIRED' });
    }
    let res;
    switch (body.action) {
      case 'ping':       res = ping_(ctx, body); break;
      case 'login':      res = login_(ctx, body); break;
      case 'setPassword': res = withLock_(function () { return setPassword_(ctx, body); }); break;
      case 'resetPassword': res = withLock_(function () { return resetPassword_(ctx, body); }); break;
      case 'pull':       res = pull_(ctx, body); break;
      case 'push':       res = withLock_(function () { return push_(ctx, body); }); break;
      case 'history':    res = history_(ctx, body); break;
      case 'issueToken': res = withLock_(function () { return issueToken_(ctx, body); }); break;
      case 'syncStatus': res = syncStatus_(ctx); break;
      case 'issueStudentTokens': res = withLock_(function () { return issueStudentTokens_(ctx, body); }); break;
      case 'studentView': res = studentView_(ctx); break;
      case 'summary':    res = summary_(body); break;
      case 'fees':       res = { ok: true, fees: feeStatusAll_(), currency: readSettings_().currency || 'ر.ق', serverTime: Date.now() }; break;
      case 'pushKey':    res = { ok: true, key: vapid_().pub }; break;
      case 'pushSubscribe': res = withLock_(function () { return pushSubscribe_(ctx, body); }); break;
      case 'pushUnsubscribe': res = withLock_(function () { return pushUnsubscribe_(body); }); break;
      case 'pushTest':   res = pushTest_(body); break;
      case 'backupNow':  res = ctx.role === 'director' ? { ok: true, id: backupNow_() } : { ok: false, error: 'FORBIDDEN' }; break;
      default:           res = { ok: false, error: 'UNKNOWN_ACTION' };
    }
    if (ctx.staffId && res && res.ok && body.action !== 'ping' && body.action !== 'login') touchStaff_(ctx.staffId);
    return json_(res);
  } catch (err) {
    return json_({ ok: false, error: 'SERVER', detail: String(err && err.message || err) });
  }
}

/* ============================== التهيئة ============================== */

/** شغّلها مرة واحدة من المحرر (وعند كل تحديث للإصدار). لا تمسح أي بيانات موجودة. */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SALT')) props.setProperty('SALT', Utilities.getUuid() + Utilities.getUuid());

  Object.keys(SHEETS).forEach(function (name) { ensureSheet_(ss, name, SHEETS[name]); });
  ensureSheet_(ss, 'Push', PUSH_HEADERS);
  const st = ensureSheet_(ss, 'Settings', ['key', 'value']);

  const s = readSettings_();
  const defaults = {
    section: CONFIG.section, batch: CONFIG.batch, centerName: CONFIG.centerName,
    status: 'active', targetGoal: '95', absentPolicy: 'exclude',
    currency: 'ر.ق', feeRemindDays: String(FEE_REMIND_DEFAULT_DAYS), feeReminders: 'on'
  };
  Object.keys(defaults).forEach(function (k) { if (s[k] === undefined || s[k] === '') writeSetting_(k, defaults[k]); });
  writeSetting_('schemaVersion', String(SCHEMA_VERSION));

  const def = ss.getSheetByName('Sheet1') || ss.getSheetByName('ورقة1');
  if (def && ss.getSheets().length > 1 && def.getLastRow() === 0) ss.deleteSheet(def);

  vapid_();
  let triggers = '';
  try { installTriggers(); triggers = '\nالإشعارات: المؤقّتات مفعّلة.'; } catch (err) { triggers = '\nتعذر تفعيل مؤقّتات الإشعارات: ' + err; }

  if (!readSettings_().directorTokenHash) {
    const token = newToken_('D');
    writeSetting_('directorTokenHash', hash_(token));
    showOnce_('تمت التهيئة (الإصدار ' + SERVER_VERSION + ').\n\nرمز المدير (احفظه الآن، لن يظهر مرة أخرى):\n\n' + token + '\n\nكلمة مرور المدير الأولية: ' + DEFAULT_DIRECTOR_PASS + ' (يُطلب تغييرها عند أول دخول)' + triggers);
  } else {
    showOnce_('الأوراق جاهزة (الإصدار ' + SERVER_VERSION + '). رمز المدير موجود مسبقاً.' + triggers);
  }
  return st;
}

/** يصدر رمز مدير جديد ويُبطل القديم. */
function resetDirectorToken() {
  const token = newToken_('D');
  writeSetting_('directorTokenHash', hash_(token));
  showOnce_('رمز المدير الجديد (احفظه الآن):\n\n' + token);
  return token;
}

/** يعيد كلمة مرور المدير إلى الافتراضية (11223344) عند نسيانها. */
function resetDirectorPassword() {
  writeSetting_('directorPassHash', '');
  showOnce_('أُعيدت كلمة مرور المدير إلى: ' + DEFAULT_DIRECTOR_PASS);
}

/** يفعّل المؤقّتات: الإشعارات كل 30 دقيقة، وتذكير الرسوم 5 مساءً، والملخص اليومي 7 مساءً، والصيانة فجر الجمعة. */
function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['notifyJob', 'dailyJob', 'maintenanceJob', 'feeJob'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('notifyJob').timeBased().everyMinutes(30).create();
  ScriptApp.newTrigger('dailyJob').timeBased().everyDays(1).atHour(19).inTimezone(TZ).create();
  ScriptApp.newTrigger('feeJob').timeBased().everyDays(1).atHour(17).inTimezone(TZ).create();
  ScriptApp.newTrigger('maintenanceJob').timeBased().onWeekDay(ScriptApp.WeekDay.FRIDAY).atHour(3).inTimezone(TZ).create();
}

/** اختبار سريع من المحرر: يتحقق من التشفير وإرسال الإشعارات. */
function selfTest() {
  const v = vapid_();
  const jwt = vapidJwt_('https://fcm.googleapis.com');
  showOnce_('الإصدار ' + SERVER_VERSION + ' يعمل.\nمفتاح الإشعارات: ' + v.pub.slice(0, 16) + '…\nJWT: ' + jwt.length + ' حرفاً\nاشتراكات الإشعارات: ' + readPush_().filter(function (p) { return !num_(p.deleted); }).length);
  return jwt;
}

/* ============================== الصلاحيات وكلمات المرور ============================== */

function auth_(token) {
  if (!token || typeof token !== 'string' || token.length < 8 || token.length > 100) return null;
  const h = hash_(token);
  const s = readSettings_();
  if (s.directorTokenHash && s.directorTokenHash === h) {
    return { role: 'director', passHash: s.directorPassHash || 'DEFAULT', ownerId: 'director' };
  }
  if (token.charAt(0) === 'P') {
    const sts = readAll_('Students');
    for (let k = 0; k < sts.length; k++) {
      if (sts[k].accessHash === h && !num_(sts[k].deleted) && sts[k].status !== 'left') {
        return { role: 'student', studentId: sts[k].id, passHash: sts[k].parentPassHash || '', ownerId: sts[k].id };
      }
    }
    return null;
  }
  const staff = readAll_('Staff');
  for (let i = 0; i < staff.length; i++) {
    const r = staff[i];
    if (r.tokenHash === h && !num_(r.deleted) && String(r.active) !== '0') {
      const role = r.role === 'supervisor' ? 'supervisor' : r.role === 'viewer' ? 'viewer' : r.role === 'accountant' ? 'accountant' : 'sheikh';
      return { role: role, staffId: r.id, passHash: r.passHash || '', ownerId: r.id };
    }
  }
  return null;
}

/** بصمة كلمة المرور (2.1): 1500 جولة HMAC-SHA256 مع ملح السكربت، لإبطاء التخمين إن تسرّب الملف. */
function passHash_(pw) {
  const salt = PropertiesService.getScriptProperties().getProperty('SALT') || '';
  const key = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'K:' + salt, Utilities.Charset.UTF_8);
  let h = Utilities.computeHmacSha256Signature(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'PW2:' + String(pw), Utilities.Charset.UTF_8), key);
  for (let i = 0; i < 1500; i++) h = Utilities.computeHmacSha256Signature(h, key);
  return 'v2$' + h.map(function (b) { const x = (b < 0 ? b + 256 : b).toString(16); return x.length === 1 ? '0' + x : x; }).join('');
}
/** يقارن كلمة المرور بالبصمة المحفوظة (يدعم بصمات 2.0 القديمة والكلمة الأولية للمدير). */
function passMatch_(pw, stored) {
  if (stored === 'DEFAULT') return String(pw) === DEFAULT_DIRECTOR_PASS;
  if (String(stored).indexOf('v2$') === 0) return passHash_(pw) === stored;
  return hash_('PW:' + String(pw)) === stored;
}
/** مفتاح الجلسة: يتغير كل 90 يوماً (تُقبل الفترة الحالية والسابقة)، ويبطل فوراً بتغيير كلمة المرور. */
function sessKey_(token, ph, back) {
  const period = Math.floor(Date.now() / (90 * 86400000)) - (back || 0);
  return hash_('SK:' + token + ':' + ph + ':' + period).slice(0, 32);
}
const skOk_ = function (body, ph) { return !!body.sk && (body.sk === sessKey_(body.token, ph, 0) || body.sk === sessKey_(body.token, ph, 1)); };

function ping_(ctx, body) {
  const s = readSettings_();
  const res = { ok: true, role: ctx.role, staffId: ctx.staffId || null, settings: publicSettings_(s), serverTime: Date.now(), version: SERVER_VERSION,
    passRequired: !!ctx.passHash, passDefault: ctx.role === 'director' && !s.directorPassHash };
  if (ctx.passHash) res.skValid = skOk_(body, ctx.passHash);
  if (ctx.role === 'director' && res.skValid) {
    const props = PropertiesService.getScriptProperties();
    res.files = {
      sheet: SpreadsheetApp.getActiveSpreadsheet().getUrl(),
      archive: props.getProperty('ARCHIVE_ID') ? 'https://docs.google.com/spreadsheets/d/' + props.getProperty('ARCHIVE_ID') + '/edit' : '',
      backups: props.getProperty('BACKUP_FOLDER') ? 'https://drive.google.com/drive/folders/' + props.getProperty('BACKUP_FOLDER') : '',
      maintenance: JSON.parse(props.getProperty('MAINT_LAST') || 'null')
    };
  }
  return res;
}

function login_(ctx, body) {
  if (!ctx.passHash) return { ok: true, sk: '' };
  const cache = CacheService.getScriptCache();
  const key = 'lf_' + hash_(body.token).slice(0, 20);
  const fails = num_(cache.get(key));
  if (fails >= 8) return { ok: false, error: 'TOO_MANY' };
  if (!passMatch_(body.password || '', ctx.passHash)) {
    cache.put(key, String(fails + 1), 900);
    return { ok: false, error: 'BAD_PASSWORD', left: 7 - fails };
  }
  cache.remove(key);
  return { ok: true, sk: sessKey_(body.token, ctx.passHash) };
}

function setPassword_(ctx, body) {
  const np = String(body.newPassword || '');
  if (ctx.passHash && !passMatch_(body.oldPassword || '', ctx.passHash)) return { ok: false, error: 'BAD_PASSWORD' };
  if (np && (np.length < 6 || np.length > 64 || np === DEFAULT_DIRECTOR_PASS)) return { ok: false, error: 'WEAK_PASSWORD' };
  if (!np && ctx.role === 'director') return { ok: false, error: 'WEAK_PASSWORD' };
  const ph = np ? passHash_(np) : '';
  if (ctx.role === 'director') writeSetting_('directorPassHash', ph);
  else if (ctx.role === 'student') writeCell_('Students', ctx.studentId, 'parentPassHash', ph);
  else writeCell_('Staff', ctx.staffId, 'passHash', ph);
  if (ctx.role === 'student') invalidateStudentCache_([ctx.studentId]);
  return { ok: true, sk: ph ? sessKey_(body.token, ph) : '', passRequired: !!ph };
}

/** المدير يزيل كلمة مرور شيخ أو مشرف أو ولي أمر نسيها. */
function resetPassword_(ctx, body) {
  if (body.staffId) return writeCell_('Staff', String(body.staffId), 'passHash', '') ? { ok: true } : { ok: false, error: 'NOT_FOUND' };
  if (body.studentId) return writeCell_('Students', String(body.studentId), 'parentPassHash', '') ? { ok: true } : { ok: false, error: 'NOT_FOUND' };
  return { ok: false, error: 'NOT_FOUND' };
}

function writeCell_(sheet, id, col, value) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheet);
  const headers = SHEETS[sheet];
  const ids = readColumns_(sh, headers, ['id']).id.map(String);
  const i = ids.indexOf(String(id));
  if (i < 0) return false;
  const rg = sh.getRange(i + 2, headers.indexOf(col) + 1);
  rg.setNumberFormat('@');
  rg.setValue(value);
  sh.getRange(i + 2, headers.indexOf('serverAt') + 1).setValue(String(nextServerAt_())); // ليصل التغيير لأجهزة الإدارة
  return true;
}

/** نطاق الشيخ: حلقاته وطلابها الحاليون. */
function sheikhScope_(staffId) {
  const halaqaIds = {};
  readAll_('Halaqat').forEach(function (h) {
    if (h.sheikhId === staffId && !num_(h.deleted)) halaqaIds[h.id] = 1;
  });
  const studentIds = {};
  readAll_('Students').forEach(function (st) {
    if (halaqaIds[st.halaqaId] && !num_(st.deleted)) studentIds[st.id] = 1;
  });
  return { halaqaIds: halaqaIds, studentIds: studentIds };
}

/* ============================== المزامنة ============================== */

function pull_(ctx, body) {
  const since = num_(body.since);
  const limit = Math.min(PAGE_LIMIT, Math.max(1, num_(body.limit) || PAGE_LIMIT));
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const scope = ctx.role === 'sheikh' ? sheikhScope_(ctx.staffId) : null;
  const visible = ctx.role === 'sheikh' ? ['Staff', 'Halaqat', 'Students', 'Entries', 'Exams']
    : ctx.role === 'accountant' ? ['Halaqat', 'Students', 'Payments']
    : ctx.role === 'director' ? ['Staff', 'Halaqat', 'Students', 'Entries', 'Exams', 'Waitlist', 'Payments']
    : ['Staff', 'Halaqat', 'Students', 'Entries', 'Exams', 'Waitlist'];

  const candidates = [];
  visible.forEach(function (name) {
    const sh = ss.getSheetByName(name);
    if (!sh) return;
    const headers = SHEETS[name];
    const filterCol = !scope ? null : name === 'Staff' ? 'id' : name === 'Halaqat' ? 'id' : name === 'Students' ? 'halaqaId' : 'studentId';
    const cols = readColumns_(sh, headers, filterCol ? ['serverAt', filterCol] : ['serverAt']);
    const sa = cols.serverAt;
    for (let i = 0; i < sa.length; i++) {
      const t = num_(sa[i]);
      if (t <= since) continue;
      if (scope) {
        const v = String(cols[filterCol][i]);
        const okRow = name === 'Staff' ? v === ctx.staffId
          : name === 'Halaqat' ? !!scope.halaqaIds[v]
          : name === 'Students' ? !!scope.halaqaIds[v]
          : !!scope.studentIds[v];
        if (!okRow) continue;
      }
      candidates.push({ sheet: name, row: i + 2, t: t });
    }
  });

  candidates.sort(function (a, b) { return a.t - b.t; });
  const more = candidates.length > limit;
  const page = candidates.slice(0, limit);
  const rows = {};
  const bySheet = {};
  page.forEach(function (c) { (bySheet[c.sheet] = bySheet[c.sheet] || []).push(c.row); });
  Object.keys(bySheet).forEach(function (name) {
    rows[name] = readRows_(ss.getSheetByName(name), SHEETS[name], bySheet[name]).map(function (r) { return publicRow_(name, r); });
  });

  const settingsAt = num_(PropertiesService.getScriptProperties().getProperty('SETTINGS_AT'));
  const res = { ok: true, role: ctx.role, rows: rows, nextSince: page.length ? page[page.length - 1].t : since, more: more, serverTime: Date.now() };
  if (!since || settingsAt > since) res.settings = publicSettings_(readSettings_());
  if (scope) res.scope = { halaqaIds: Object.keys(scope.halaqaIds), studentIds: Object.keys(scope.studentIds) };
  return res;
}

function push_(ctx, body) {
  const s = readSettings_();
  const incomingSettings = body.settings && typeof body.settings === 'object' ? body.settings : null;
  const reopening = ctx.role === 'director' && incomingSettings && incomingSettings.status === 'active';
  if (s.status === 'archived' && !reopening) return { ok: false, error: 'ARCHIVED' };

  const rights = WRITE_RIGHTS[ctx.role] || {};
  const scope = ctx.role === 'sheikh' ? sheikhScope_(ctx.staffId) : null;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const result = { ok: true, accepted: [], stale: [], rejected: [] };

  if (incomingSettings) {
    if (ctx.role !== 'director') {
      result.rejected.push({ id: 'settings', reason: 'FORBIDDEN' });
    } else {
      Object.keys(incomingSettings).forEach(function (k) {
        if (SETTINGS_EDITABLE[k]) writeSetting_(k, clean_(incomingSettings[k], k === 'holidays' ? 3000 : MAX_TEXT));
      });
      PropertiesService.getScriptProperties().setProperty('SETTINGS_AT', String(nextServerAt_()));
    }
  }

  const rowsIn = body.rows && typeof body.rows === 'object' ? body.rows : {};
  const touchedStudents = {};
  Object.keys(rowsIn).forEach(function (name) {
    const list = Array.isArray(rowsIn[name]) ? rowsIn[name] : [];
    if (!SHEETS[name]) { list.forEach(function (o) { result.rejected.push({ id: o && o.id, reason: 'UNKNOWN_SHEET' }); }); return; }
    if (!rights[name]) { list.forEach(function (o) { result.rejected.push({ id: o && o.id, reason: 'FORBIDDEN' }); }); return; }

    const headers = SHEETS[name];
    const sh = ss.getSheetByName(name);
    const keyCols = readColumns_(sh, headers, ['id', 'updatedAt']);
    const index = {};
    keyCols.id.forEach(function (id, i) { if (id !== '') index[String(id)] = { row: i + 2, updatedAt: num_(keyCols.updatedAt[i]) }; });
    const existing = name === 'Staff' || name === 'Students' ? mapById_(readAll_(name)) : null;
    const studentIdsAll = (name === 'Exams' && ctx.role === 'supervisor') || name === 'Payments' ? mapById_(readAll_('Students')) : null;
    const prevPay = name === 'Payments' ? mapById_(readAll_('Payments')) : null;

    const appends = [];
    const updates = [];
    const seen = {};
    list.forEach(function (o) {
      if (!o || typeof o.id !== 'string' || !/^[A-Za-z0-9_\-]{1,64}$/.test(o.id)) { result.rejected.push({ id: o && o.id, reason: 'BAD_ID' }); return; }
      if (seen[o.id]) { result.rejected.push({ id: o.id, reason: 'DUPLICATE_IN_BATCH' }); return; }
      seen[o.id] = 1;
      if (scope && !scope.studentIds[String(o.studentId)]) { result.rejected.push({ id: o.id, reason: 'NOT_YOUR_STUDENT' }); return; }
      if (studentIdsAll && !studentIdsAll[String(o.studentId)]) { result.rejected.push({ id: o.id, reason: 'UNKNOWN_STUDENT' }); return; }
      const ex = index[o.id];
      if (ex && num_(o.updatedAt) < ex.updatedAt) { result.stale.push(o.id); return; }
      if (ex && scope) {
        const old = readRows_(sh, headers, [ex.row])[0];
        if (!scope.studentIds[String(old.studentId)]) { result.rejected.push({ id: o.id, reason: 'NOT_YOUR_STUDENT' }); return; }
      }
      if (name === 'Payments' && (!(num_(o.amount) > 0) || num_(o.amount) > 1e7)) { result.rejected.push({ id: o.id, reason: 'BAD_AMOUNT' }); return; }
      if (name === 'Students' && o.feePlan && !FEE_PLANS[o.feePlan]) { result.rejected.push({ id: o.id, reason: 'BAD_FEE_PLAN' }); return; }
      const prev = existing && existing[o.id];
      const values = headers.map(function (h) {
        if (h === 'serverAt') return 0;
        if (h === 'recordedBy') return prevPay && prevPay[o.id] ? prevPay[o.id].recordedBy : (ctx.staffId || 'director'); // يحفظه الخادم: من سجّل الدفعة أول مرة
        if (SERVER_FIELDS[h]) return prev ? prev[h] : '';
        if (h === 'updatedAt') return num_(o.updatedAt) || Date.now();
        if (h === 'deleted') return num_(o.deleted) ? 1 : 0;
        return clean_(o[h]);
      });
      if (ex) updates.push({ row: ex.row, values: values, id: o.id });
      else appends.push({ values: values, id: o.id });
      touchedStudents[name === 'Students' ? o.id : String(o.studentId || '')] = 1;
    });

    const saCol = headers.indexOf('serverAt');
    updates.forEach(function (u) {
      u.values[saCol] = nextServerAt_();
      const rg = sh.getRange(u.row, 1, 1, headers.length);
      rg.setNumberFormat('@');
      rg.setValues([u.values]);
      result.accepted.push(u.id);
    });
    if (appends.length) {
      appends.forEach(function (a) { a.values[saCol] = nextServerAt_(); });
      const start = Math.max(sh.getLastRow(), 1) + 1;
      const rg = sh.getRange(start, 1, appends.length, headers.length);
      rg.setNumberFormat('@');
      rg.setValues(appends.map(function (a) { return a.values; }));
      appends.forEach(function (a) { result.accepted.push(a.id); });
    }
  });

  invalidateStudentCache_(Object.keys(touchedStudents).filter(function (k) { return k; }));
  result.serverTime = Date.now();
  return result;
}

function history_(ctx, body) {
  const ids = Array.isArray(body.studentIds) ? body.studentIds.slice(0, HISTORY_MAX_IDS).map(String) : [];
  if (!ids.length) return { ok: true, rows: { Entries: [], Exams: [] } };
  const allowed = {};
  if (ctx.role === 'sheikh') {
    const scope = sheikhScope_(ctx.staffId);
    ids.forEach(function (id) { if (scope.studentIds[id]) allowed[id] = 1; });
  } else {
    ids.forEach(function (id) { allowed[id] = 1; });
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const rows = {};
  ['Entries', 'Exams'].forEach(function (name) {
    const sh = ss.getSheetByName(name);
    const headers = SHEETS[name];
    const col = readColumns_(sh, headers, ['studentId']).studentId;
    const want = [];
    col.forEach(function (v, i) { if (allowed[String(v)]) want.push(i + 2); });
    rows[name] = readRows_(sh, headers, want).map(function (r) { return publicRow_(name, r); });
  });
  return { ok: true, rows: rows, denied: ids.filter(function (id) { return !allowed[id]; }), serverTime: Date.now() };
}

function issueToken_(ctx, body) {
  if (ctx.role !== 'director') return { ok: false, error: 'FORBIDDEN' };
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Staff');
  const headers = SHEETS.Staff;
  const ids = readColumns_(sh, headers, ['id']).id;
  const i = ids.indexOf(String(body.staffId));
  if (i < 0) return { ok: false, error: 'NOT_FOUND' };
  const token = newToken_('S');
  sh.getRange(i + 2, headers.indexOf('tokenHash') + 1).setValue(hash_(token));
  return { ok: true, staffId: String(body.staffId), token: token };
}

function issueStudentTokens_(ctx, body) {
  if (ctx.role !== 'director') return { ok: false, error: 'FORBIDDEN' };
  const want = {};
  (Array.isArray(body.studentIds) ? body.studentIds : []).slice(0, 1500).forEach(function (id) { want[String(id)] = 1; });
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Students');
  const headers = SHEETS.Students;
  const ids = readColumns_(sh, headers, ['id']).id.map(String);
  const col = headers.indexOf('accessHash') + 1;
  const hashes = readColumns_(sh, headers, ['accessHash']).accessHash.map(function (v) { return [v]; });
  const tokens = {};
  const saCol = headers.indexOf('serverAt') + 1;
  const stamps = readColumns_(sh, headers, ['serverAt']).serverAt.map(function (v) { return [v]; });
  ids.forEach(function (id, i) {
    if (!want[id]) return;
    const t = newToken_('P');
    tokens[id] = t;
    hashes[i] = [hash_(t)];
    stamps[i] = [String(nextServerAt_())];
  });
  if (ids.length) {
    const rg = sh.getRange(2, col, ids.length, 1);
    rg.setNumberFormat('@');
    rg.setValues(hashes);
    sh.getRange(2, saCol, ids.length, 1).setValues(stamps);
  }
  invalidateStudentCache_(Object.keys(tokens));
  return { ok: true, tokens: tokens };
}

function studentView_(ctx) {
  const cache = CacheService.getScriptCache();
  const key = 'sv_' + ctx.studentId;
  const hit = cache.get(key);
  if (hit) { const o = JSON.parse(hit); o.cached = true; return o; }

  const st = mapById_(readAll_('Students'))[ctx.studentId];
  const hal = mapById_(readAll_('Halaqat'))[st.halaqaId] || {};
  const sheikh = mapById_(readAll_('Staff'))[hal.sheikhId] || {};
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const pick = function (name) {
    const sh = ss.getSheetByName(name);
    const col = readColumns_(sh, SHEETS[name], ['studentId']).studentId;
    const rows = [];
    col.forEach(function (v, i) { if (String(v) === ctx.studentId) rows.push(i + 2); });
    return readRows_(sh, SHEETS[name], rows).filter(function (r) { return !num_(r.deleted); });
  };
  const entries = pick('Entries')
    .filter(function (r) { return !PARENT_HIDDEN_ATTENDANCE[r.attendance]; })
    .map(function (r) { const o = publicRow_('Entries', r); delete o.noteInternal; delete o.serverAt; delete o.deleted; return o; });
  const exams = pick('Exams').map(function (r) { const o = publicRow_('Exams', r); delete o.serverAt; delete o.deleted; return o; });
  const res = {
    ok: true, role: 'student',
    settings: publicSettings_(readSettings_()),
    student: { id: st.id, name: st.name, levelId: st.levelId, stageId: st.stageId, halaqaName: hal.name || '', period: hal.period || '', sheikhName: sheikh.name || '', hasPass: !!st.parentPassHash },
    entries: entries, exams: exams, fees: feeStatus_(st), generatedAt: Date.now()
  };
  try { const txt = JSON.stringify(res); if (txt.length < 95000) cache.put(key, txt, STUDENT_CACHE_SECONDS); } catch (err) { /* لا شيء */ }
  return res;
}

function invalidateStudentCache_(studentIds) {
  if (!studentIds.length) return;
  try { CacheService.getScriptCache().removeAll(studentIds.map(function (id) { return 'sv_' + id; })); } catch (err) { /* غير حرج */ }
}

function syncStatus_(ctx) {
  if (ctx.role === 'sheikh' || ctx.role === 'viewer' || ctx.role === 'accountant') return { ok: false, error: 'FORBIDDEN' };
  const list = readAll_('Staff').filter(function (r) { return !num_(r.deleted); }).map(function (r) {
    return { id: r.id, name: r.name, role: r.role, hasToken: !!r.tokenHash, hasPass: !!r.passHash, lastSyncAt: num_(r.lastSyncAt) || null };
  });
  return { ok: true, staff: list, serverTime: Date.now() };
}

/* ============================== ملخص القسم (للمشرف العام) ============================== */

const todayIso_ = function () { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); };
const dow_ = function (iso) { return new Date(iso + 'T12:00:00Z').getUTCDay(); };
/** العطل الرسمية من الإعدادات: سطر لكل عطلة «2026-12-18 اليوم الوطني» أو فترة «2027-03-20 إلى 2027-03-24 عيد الفطر». */
function parseHolidays_(text) {
  const set = {};
  String(text || '').split(/[\n,،]+/).forEach(function (line) {
    const m = /(\d{4}-\d{2}-\d{2})(?:\s*(?:إلى|الى|حتى|to|:)\s*|\s+-\s+)?(\d{4}-\d{2}-\d{2})?/.exec(line);
    if (!m) return;
    let d = m[1], g = 0;
    const end = m[2] && m[2] >= m[1] ? m[2] : m[1];
    while (d <= end && g++ < 400) { set[d] = 1; d = addDaysIso_(d, 1); }
  });
  return set;
}
let HOLIDAYS_ = null;
function isWork_(iso) {
  const g = dow_(iso);
  if (g === 5 || g === 6) return false;
  if (!HOLIDAYS_) HOLIDAYS_ = parseHolidays_(readSettings_().holidays);
  return !HOLIDAYS_[iso];
}
function addDaysIso_(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function lastWork_(iso) { let x = iso; while (!isWork_(x)) x = addDaysIso_(x, -1); return x; }
function nextWork_(iso) { let x = addDaysIso_(iso, 1); while (!isWork_(x)) x = addDaysIso_(x, 1); return x; }
function dayScore_(e, policy) {
  if (e.attendance === 'absent') return policy === 'include' ? 0 : null;
  if (e.attendance !== 'present') return null;
  const g = [];
  if (e.nmRange) g.push(num_(e.nmGrade));
  if (e.rrRange) g.push(num_(e.rrGrade));
  if (e.orRange) g.push(num_(e.orGrade));
  return g.length ? Math.round(g.reduce(function (a, b) { return a + b; }, 0) / g.length) : null;
}
const avg_ = function (a) { return a.length ? Math.round(a.reduce(function (x, y) { return x + y; }, 0) / a.length) : null; };
const pct_ = function (a, b) { return b ? Math.round(a / b * 100) : null; };

/** ملخص خفيف لكامل القسم في نطاق تاريخ، يُحسب على الخادم ويُخزَّن 5 دقائق. */
function summary_(body) {
  const today = todayIso_();
  const to = /^\d{4}-\d{2}-\d{2}$/.test(body.to || '') ? body.to : today;
  const from = /^\d{4}-\d{2}-\d{2}$/.test(body.from || '') ? body.from : addDaysIso_(today, -6);
  const cache = CacheService.getScriptCache();
  const ck = 'sum_' + from + '_' + to;
  const hit = cache.get(ck);
  if (hit) return JSON.parse(hit);

  const s = readSettings_(), pol = s.absentPolicy || 'exclude', goal = num_(s.targetGoal) || 95;
  const staff = mapById_(readAll_('Staff'));
  const hals = readAll_('Halaqat').filter(function (h) { return !num_(h.deleted); });
  const studs = readAll_('Students').filter(function (x) { return !num_(x.deleted) && x.status !== 'left'; });
  const stuMap = mapById_(studs);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cols = readColumns_(ss.getSheetByName('Entries'), SHEETS.Entries, ['studentId', 'date', 'attendance', 'nmRange', 'nmGrade', 'rrRange', 'rrGrade', 'orRange', 'orGrade', 'deleted']);
  const ref = lastWork_(today);
  const per = {}, hist = {};
  let drafts = 0;
  for (let i = 0; i < cols.studentId.length; i++) {
    if (num_(cols.deleted[i])) continue;
    const sid = String(cols.studentId[i]);
    if (!stuMap[sid]) continue;
    let date = cols.date[i];
    if (date instanceof Date) date = Utilities.formatDate(date, TZ, 'yyyy-MM-dd');
    date = String(date);
    const att = String(cols.attendance[i]);
    if (att === 'draft') { if (date >= today) drafts++; continue; }
    if (!DONE_ATT[att]) continue;
    (hist[sid] = hist[sid] || []).push({ date: date, att: att });
    const p = per[sid] = per[sid] || { scores: [], present: 0, absent: 0, excused: 0, ref: false };
    if (date === ref) p.ref = true;
    if (date < from || date > to) continue;
    if (att === 'present') p.present++; else if (att === 'absent') p.absent++; else p.excused++;
    const sc = dayScore_({ attendance: att, nmRange: cols.nmRange[i], nmGrade: cols.nmGrade[i], rrRange: cols.rrRange[i], rrGrade: cols.rrGrade[i], orRange: cols.orRange[i], orGrade: cols.orGrade[i] }, pol);
    if (sc !== null) p.scores.push(sc);
  }
  const now = Date.now(), DAY = 86400000;
  const all = [], ranked = [];
  let pres = 0, abs = 0, exc = 0, doneRef = 0;
  const halRows = hals.map(function (h) {
    const hs = studs.filter(function (x) { return x.halaqaId === h.id; });
    const sc = [];
    let hp = 0, ha = 0, hd = 0;
    hs.forEach(function (x) {
      const p = per[x.id]; if (!p) return;
      sc.push.apply(sc, p.scores); hp += p.present; ha += p.absent; exc += p.excused;
      if (p.ref) hd++;
      const a = avg_(p.scores);
      if (a !== null && p.present >= 3) ranked.push({ name: x.name, halaqa: h.name, avg: a });
    });
    all.push.apply(all, sc); pres += hp; abs += ha; doneRef += hd;
    const sh = staff[h.sheikhId] || {};
    return { id: h.id, name: h.name, sheikh: sh.name || '', period: h.period, students: hs.length, avg: avg_(sc), att: pct_(hp, hp + ha), done: hd, lastSync: num_(sh.lastSyncAt) || null, hasToken: !!sh.tokenHash };
  });
  ranked.sort(function (a, b) { return b.avg - a.avg; });
  const abs3 = [];
  Object.keys(hist).forEach(function (sid) {
    const d = hist[sid].sort(function (a, b) { return a.date < b.date ? -1 : 1; }).slice(-3);
    if (d.length === 3 && d.every(function (e) { return e.att === 'absent'; }) && d[2].date >= addDaysIso_(today, -7)) abs3.push(stuMap[sid].name);
  });
  const exams = readAll_('Exams').filter(function (e) { return !num_(e.deleted) && e.status === 'tested' && e.date >= from && e.date <= to; });
  const res = {
    ok: true, section: s.section, batch: s.batch, centerName: s.centerName, status: s.status, targetGoal: goal,
    range: { from: from, to: to }, ref: ref,
    totals: { students: studs.length, halaqat: hals.length, avg: avg_(all), att: pct_(pres, pres + abs), present: pres, absent: abs, excused: exc, doneRef: doneRef },
    halaqat: halRows,
    top: ranked.slice(0, 10),
    weak: ranked.filter(function (r) { return r.avg < 75; }).slice(-10).reverse(),
    alerts: {
      noSync: halRows.filter(function (h) { return h.hasToken && (!h.lastSync || now - h.lastSync > 2 * DAY); }).map(function (h) { return h.name; }),
      noToken: halRows.filter(function (h) { return !h.hasToken; }).length,
      low: ranked.filter(function (r) { return r.avg < 75; }).length,
      abs3: abs3, drafts: drafts
    },
    exams: { n: exams.length, avg: avg_(exams.map(function (e) { return num_(e.score); })) },
    generatedAt: now
  };
  try { cache.put(ck, JSON.stringify(res), 300); } catch (err) { /* كبير جداً */ }
  return res;
}

/* ============================== إشعارات الجوال (Web Push) ============================== */

function readPush_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Push');
  if (!sh) return [];
  const n = sh.getLastRow() - 1;
  if (n <= 0) return [];
  return sh.getRange(2, 1, n, PUSH_HEADERS.length).getValues().map(function (v, i) {
    const o = {}; PUSH_HEADERS.forEach(function (h, j) { o[h] = v[j]; }); o._row = i + 2; return o;
  });
}

function pushSubscribe_(ctx, body) {
  const ep = String(body.endpoint || '');
  if (!/^https:\/\/[^\s]{10,900}$/.test(ep)) return { ok: false, error: 'BAD_ENDPOINT' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName('Push') || ensureSheet_(ss, 'Push', PUSH_HEADERS);
  const id = hash_('EP:' + ep + '|' + ctx.ownerId).slice(0, 24); // صف لكل (جهاز × حساب)، فولي الأمر يشترك لكل أبنائه
  const row = [id, ctx.role, ctx.ownerId, ep, String(Date.now()), '', '0', '0'];
  const ex = readPush_().filter(function (p) { return p.id === id; })[0];
  const rg = ex ? sh.getRange(ex._row, 1, 1, PUSH_HEADERS.length) : sh.getRange(Math.max(sh.getLastRow(), 1) + 1, 1, 1, PUSH_HEADERS.length);
  rg.setNumberFormat('@');
  rg.setValues([row]);
  return { ok: true, id: id };
}

function pushUnsubscribe_(body) {
  const ep = String(body.endpoint || '');
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Push');
  readPush_().forEach(function (p) { if (String(p.endpoint) === ep) sh.getRange(p._row, PUSH_HEADERS.indexOf('deleted') + 1).setValue('1'); });
  return { ok: true };
}

function pushTest_(body) {
  const ep = String(body.endpoint || '');
  const sub = readPush_().filter(function (p) { return String(p.endpoint) === ep && !num_(p.deleted); })[0];
  if (!sub) return { ok: false, error: 'NOT_SUBSCRIBED' };
  const r = sendPush_([{ sub: sub, msg: { title: 'تجربة الإشعارات', body: 'تعمل الإشعارات على هذا الجهاز بنجاح ✓', url: '' } }]);
  return { ok: true, sent: r.sent, failed: r.failed, codes: r.codes };
}

/** يعيد رسائل الاشتراك المنتظرة (يطلبه عامل الخدمة عند وصول الإشعار). */
function pushInbox_(body) {
  const key = inboxKey_(String(body.endpoint || ''));
  const cache = CacheService.getScriptCache();
  const raw = cache.get(key);
  cache.remove(key);
  return { ok: true, messages: raw ? JSON.parse(raw) : [] };
}

const inboxKey_ = function (ep) { return 'pi_' + hash_('EP:' + ep).slice(0, 24); };

/** يضع الرسائل في صندوق كل اشتراك ثم يرسل إشعاراً فارغاً يوقظ الجهاز ليجلبها. */
function sendPush_(items) {
  const cache = CacheService.getScriptCache();
  const bySub = {};
  items.forEach(function (it) {
    const ep = String(it.sub.endpoint);
    const o = bySub[ep] = bySub[ep] || { sub: it.sub, rows: [], msgs: [] };
    if (o.rows.indexOf(it.sub) < 0) o.rows.push(it.sub);
    o.msgs.push(it.msg);
  });
  const subs = Object.keys(bySub).map(function (k) { return bySub[k]; });
  subs.forEach(function (o) {
    const key = inboxKey_(String(o.sub.endpoint));
    o.msgs = o.msgs.filter(function (m) { return m; });
    if (!o.msgs.length) return; // إيقاظ فقط (من دفعة مؤجلة)
    const old = cache.get(key);
    const list = (old ? JSON.parse(old) : []).concat(o.msgs).slice(-8);
    cache.put(key, JSON.stringify(list), 21600);
  });
  const reqs = subs.map(function (o) {
    const ep = String(o.sub.endpoint);
    const aud = ep.match(/^https:\/\/[^\/]+/)[0];
    return { url: ep, method: 'post', payload: '', muteHttpExceptions: true,
      headers: { Authorization: 'vapid t=' + vapidJwt_(aud) + ', k=' + vapid_().pub, TTL: '43200', Urgency: 'normal' } };
  });
  const out = { sent: 0, failed: 0, codes: [], deferred: 0 };
  if (!reqs.length) return out;
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Push');
  // على دفعات متباعدة: كل جوال يطلب رسالته فور وصول الإشعار، فلا نوقظها كلها في اللحظة نفسها
  const started = Date.now();
  const resps = [];
  for (let b = 0; b < reqs.length; b += PUSH_BATCH) {
    if (Date.now() - started > 240000) {
      const rest = subs.slice(b).map(function (o) { return o.sub.id; });
      const cache = CacheService.getScriptCache();
      const old = JSON.parse(cache.get('push_backlog') || '[]');
      cache.put('push_backlog', JSON.stringify(old.concat(rest).slice(-3500)), 21600);
      out.deferred = rest.length;
      break;
    }
    UrlFetchApp.fetchAll(reqs.slice(b, b + PUSH_BATCH)).forEach(function (r) { resps.push(r); });
    if (b + PUSH_BATCH < reqs.length) Utilities.sleep(PUSH_GAP_MS);
  }
  resps.forEach(function (r, i) {
    const code = r.getResponseCode();
    out.codes.push(code);
    const c = PUSH_HEADERS.indexOf.bind(PUSH_HEADERS);
    const good = code >= 200 && code < 300;
    if (good) out.sent++; else out.failed++;
    subs[i].rows.forEach(function (sub) {
      if (good) sh.getRange(sub._row, c('lastOkAt') + 1, 1, 2).setValues([[String(Date.now()), '0']]);
      else sh.getRange(sub._row, c('fails') + 1, 1, 2).setValues([[String(num_(sub.fails) + 1), code === 404 || code === 410 || num_(sub.fails) >= 5 ? '1' : '0']]);
    });
  });
  return out;
}

const surahN_ = function (n) { return SURAH_NAMES[n - 1] || ''; };
function rangeText_(e) {
  const parts = [];
  let m = /^(\d+):(\d+)-(\d+)$/.exec(e.nmRange || '');
  if (m) parts.push('الحفظ: ' + surahN_(+m[1]) + ' ' + m[2] + '–' + m[3]);
  m = /^(\d+):(\d+)-(\d+):(\d+)$/.exec(e.rrRange || '');
  if (m) parts.push('المراجعة الجديدة: ' + (m[1] === m[3] ? surahN_(+m[1]) + ' ' + m[2] + '–' + m[4] : surahN_(+m[1]) + ' ' + m[2] + ' – ' + surahN_(+m[3]) + ' ' + m[4]));
  m = /^(\d+)-(\d+)$/.exec(e.orRange || '');
  if (m) parts.push('القديمة: ' + (m[1] === m[2] ? surahN_(+m[1]) : surahN_(+m[1]) + ' – ' + surahN_(+m[2])));
  return parts.join(' · ');
}
const gradeName_ = function (s) { return s >= 100 ? 'ممتاز' : s >= 85 ? 'جيد جداً' : s >= 70 ? 'جيد' : 'لم يحفظ'; };
const ATT_TEXT = { absent: 'غائب بدون عذر', excused: 'معذور', no_recitation: 'لا يوجد تسميع', trip: 'رحلة', competition: 'مسابقة' };

/** كل 30 دقيقة: إشعار أولياء الأمور بنتيجة التسميع والواجب المعتمد. */
function notifyJob() {
  const props = PropertiesService.getScriptProperties();
  const subs = readPush_().filter(function (p) { return !num_(p.deleted) && p.role === 'student'; });
  const since = num_(props.getProperty('NOTIFY_AT'));
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName('Entries');
  const cols = readColumns_(sh, SHEETS.Entries, ['serverAt', 'studentId']);
  let maxT = since;
  const rowsWanted = [];
  cols.serverAt.forEach(function (t, i) { t = num_(t); if (t > maxT) maxT = t; if (since && t > since) rowsWanted.push(i + 2); });
  props.setProperty('NOTIFY_AT', String(maxT));
  // أولاً: إيقاظ الأجهزة التي تأجل إشعارها في التشغيل السابق
  const cache = CacheService.getScriptCache();
  const backlog = JSON.parse(cache.get('push_backlog') || '[]');
  if (backlog.length) {
    cache.remove('push_backlog');
    const byId = {}; readPush_().forEach(function (p) { if (!num_(p.deleted)) byId[p.id] = p; });
    sendPush_(backlog.filter(function (id) { return byId[id]; }).map(function (id) { return { sub: byId[id], msg: null }; }));
  }
  if (!since || !subs.length || !rowsWanted.length) return 0;
  const owners = {}; subs.forEach(function (p) { (owners[p.ownerId] = owners[p.ownerId] || []).push(p); });
  const rows = readRows_(sh, SHEETS.Entries, rowsWanted.filter(function (r) { return owners[String(cols.studentId[r - 2])]; }));
  const today = todayIso_(), yesterday = addDaysIso_(today, -1);
  const stu = mapById_(readAll_('Students'));
  const per = {};
  rows.forEach(function (e) {
    if (num_(e.deleted) || !stu[e.studentId]) return;
    const p = per[e.studentId] = per[e.studentId] || { done: null, plan: null };
    if (DONE_ATT[e.attendance] && e.date >= yesterday) { if (!p.done || e.date >= p.done.date) p.done = e; }
    if (e.attendance === 'planned' && e.date >= today) { if (!p.plan || e.date <= p.plan.date) p.plan = e; }
  });
  const girl = readSettings_().section === 'girls';
  const items = [];
  Object.keys(per).forEach(function (sid) {
    const p = per[sid], name = stu[sid].name, lines = [];
    if (p.done) {
      if (p.done.attendance === 'present') { const sc = dayScore_(p.done, 'exclude'); lines.push('تسميع ' + (p.done.date === today ? 'اليوم' : WEEKDAYS_AR[dow_(p.done.date)]) + ': ' + (sc === null ? 'تم' : gradeName_(sc) + ' (' + sc + '%)')); if (p.done.noteParent) lines.push((girl ? 'ملاحظة المعلمة: ' : 'ملاحظة الشيخ: ') + p.done.noteParent); }
      else lines.push(ATT_TEXT[p.done.attendance] + ' — ' + WEEKDAYS_AR[dow_(p.done.date)]);
    }
    if (p.plan) lines.push('واجب ' + WEEKDAYS_AR[dow_(p.plan.date)] + ': ' + rangeText_(p.plan));
    if (!lines.length) return;
    owners[sid].forEach(function (sub) { items.push({ sub: sub, msg: { title: name, body: lines.join('\n'), url: '#/parent' } }); });
  });
  return sendPush_(items).sent;
}

/** يومياً الساعة 7 مساءً (أيام الدوام): تذكير المشايخ وملخص للإدارة والمشرف العام. */
function dailyJob() {
  const today = todayIso_();
  if (!isWork_(today)) return 0;
  const subs = readPush_().filter(function (p) { return !num_(p.deleted) && p.role !== 'student' && p.role !== 'accountant'; });
  if (!subs.length) return 0;
  const sum = summary_({ from: today, to: today });
  const t = sum.totals, a = sum.alerts;
  const adminLines = ['تسميع اليوم: ' + t.doneRef + ' من ' + t.students + (t.avg !== null ? ' · المعدل ' + t.avg + '%' : '') + (t.att !== null ? ' · الحضور ' + t.att + '%' : '')];
  if (a.noSync.length) adminLines.push(a.noSync.length + ' حلقة لم تزامن منذ يومين');
  if (a.abs3.length) adminLines.push(a.abs3.length + ' طلاب غابوا 3 أيام متتالية');
  if (a.drafts) adminLines.push(a.drafts + ' واجباً لم يُعتمد');
  const sectionName = sum.section === 'girls' ? 'قسم البنات' : 'قسم البنين';
  // تذكير الشيخ: من لم يُسمَّع اليوم، والواجبات غير المعتمدة للغد
  const hals = readAll_('Halaqat').filter(function (h) { return !num_(h.deleted); });
  const studs = readAll_('Students').filter(function (x) { return !num_(x.deleted) && x.status !== 'left'; });
  const cols = readColumns_(SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Entries'), SHEETS.Entries, ['studentId', 'date', 'attendance', 'deleted']);
  const next = nextWork_(today);
  const doneToday = {}, draftNext = {};
  cols.studentId.forEach(function (sid, i) {
    if (num_(cols.deleted[i])) return;
    const d = cols.date[i] instanceof Date ? Utilities.formatDate(cols.date[i], TZ, 'yyyy-MM-dd') : String(cols.date[i]);
    if (d === today && DONE_ATT[cols.attendance[i]]) doneToday[sid] = 1;
    if (d === next && cols.attendance[i] === 'draft') draftNext[sid] = 1;
  });
  const items = [];
  subs.forEach(function (sub) {
    if (sub.role === 'sheikh') {
      const mine = {}; hals.forEach(function (h) { if (h.sheikhId === sub.ownerId) mine[h.id] = 1; });
      const ms = studs.filter(function (x) { return mine[x.halaqaId]; });
      if (!ms.length) return;
      const done = ms.filter(function (x) { return doneToday[x.id]; }).length;
      const dr = ms.filter(function (x) { return draftNext[x.id]; }).length;
      if (done >= ms.length && !dr) return;
      const lines = [];
      if (done < ms.length) lines.push('سُجّل تسميع ' + done + ' من ' + ms.length + ' طالباً اليوم.');
      if (dr) lines.push(dr + ' واجبات للغد بانتظار اعتمادك.');
      lines.push('لا تنسَ المزامنة.');
      items.push({ sub: sub, msg: { title: 'تذكير متابعة الحلقة', body: lines.join('\n'), url: '#/agenda' } });
    } else {
      items.push({ sub: sub, msg: { title: 'ملخص اليوم — ' + sectionName, body: adminLines.join('\n'), url: sub.role === 'viewer' ? '#/overview' : '#/dash' } });
    }
  });
  return sendPush_(items).sent;
}

/* ============================== الرسوم والاشتراكات ============================== */

/**
 * الفصول من الإعدادات: سطر لكل فصل «2026-09-01 إلى 2026-12-31 الفصل الأول».
 * يُعاد ترتيبها بتاريخ البداية.
 */
function parseTerms_(text) {
  const out = [];
  String(text || '').split(/\n+/).forEach(function (line) {
    const m = /(\d{4}-\d{2}-\d{2})\s*(?:إلى|الى|حتى|to|-|:)?\s*(\d{4}-\d{2}-\d{2})?\s*(.*)$/.exec(line.trim());
    if (!m) return;
    out.push({ from: m[1], to: m[2] && m[2] >= m[1] ? m[2] : m[1], name: (m[3] || '').trim() });
  });
  return out.sort(function (a, b) { return a.from < b.from ? -1 : 1; });
}

const monthsBetween_ = function (fromIso, toIso) {
  const a = fromIso.slice(0, 7).split('-').map(Number), b = toIso.slice(0, 7).split('-').map(Number);
  return Math.max(0, (b[0] - a[0]) * 12 + (b[1] - a[1]) + 1);
};

/**
 * حالة رسوم طالب: المستحق حتى اليوم، والمدفوع، والرصيد المتبقي.
 * شهري: كل شهر بدأ منذ feeStart. فصلي: كل فصل بدأ منذ feeStart. بالحصة: كل حصة حضرها منذ feeStart.
 * ctx اختياري لتمرير بيانات مقروءة مسبقاً (لحساب كل الطلاب بقراءة واحدة).
 */
function feeStatus_(st, ctx) {
  const plan = FEE_PLANS[st.feePlan] ? st.feePlan : '';
  const amount = num_(st.feeAmount);
  if (!plan || !(amount > 0)) return { plan: '', amount: 0, due: 0, paid: 0, balance: 0, units: 0, payments: [] };
  ctx = ctx || {};
  const today = todayIso_();
  const start = /^\d{4}-\d{2}-\d{2}$/.test(st.feeStart || '') ? st.feeStart : today;
  let units = 0;
  if (start <= today) {
    if (plan === 'monthly') units = monthsBetween_(start, today);
    else if (plan === 'term') {
      const terms = ctx.terms || parseTerms_(readSettings_().terms);
      units = terms.filter(function (t) { return t.from <= today && t.to >= start; }).length;
    } else {
      const att = ctx.presentByStudent || presentCounts_(start);
      units = (att[st.id] || []).filter(function (d) { return d >= start; }).length;
    }
  }
  const payments = (ctx.paymentsByStudent ? ctx.paymentsByStudent[st.id] || [] : readAll_('Payments').filter(function (p) { return p.studentId === st.id && !num_(p.deleted); }))
    .map(function (p) { return { id: p.id, amount: num_(p.amount), date: p.date, period: p.period, method: p.method }; })
    .sort(function (a, b) { return a.date < b.date ? 1 : -1; });
  const paid = payments.reduce(function (a, p) { return a + p.amount; }, 0);
  const due = units * amount;
  return { plan: plan, planName: FEE_PLANS[plan], amount: amount, start: start, units: units, due: due, paid: paid, balance: Math.round((due - paid) * 100) / 100, payments: payments.slice(0, 24) };
}

/** تواريخ الحضور لكل طالب منذ تاريخ معيّن (لحساب الرسوم بالحصة). */
function presentCounts_(sinceIso) {
  const cols = readColumns_(SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Entries'), SHEETS.Entries, ['studentId', 'date', 'attendance', 'deleted']);
  const out = {};
  cols.studentId.forEach(function (sid, i) {
    if (num_(cols.deleted[i]) || String(cols.attendance[i]) !== 'present') return;
    const d = cols.date[i] instanceof Date ? Utilities.formatDate(cols.date[i], TZ, 'yyyy-MM-dd') : String(cols.date[i]);
    if (sinceIso && d < sinceIso) return;
    (out[String(sid)] = out[String(sid)] || []).push(d);
  });
  return out;
}

/** حالة الرسوم لكل الطلاب الحاليين، للمدير والمحاسب (بقراءة واحدة لكل ورقة). */
function feeStatusAll_() {
  const studs = readAll_('Students').filter(function (x) { return !num_(x.deleted) && x.status !== 'left' && FEE_PLANS[x.feePlan]; });
  const byStu = {};
  readAll_('Payments').forEach(function (p) { if (!num_(p.deleted)) (byStu[p.studentId] = byStu[p.studentId] || []).push(p); });
  const needSessions = studs.some(function (x) { return x.feePlan === 'session'; });
  const ctx = { terms: parseTerms_(readSettings_().terms), paymentsByStudent: byStu, presentByStudent: needSessions ? presentCounts_('') : {} };
  return studs.map(function (x) {
    const f = feeStatus_(x, ctx);
    return { studentId: x.id, name: x.name, guardianName: x.guardianName, guardianPhone: x.guardianPhone, halaqaId: x.halaqaId,
      plan: f.plan, amount: f.amount, due: f.due, paid: f.paid, balance: f.balance, units: f.units,
      lastPaid: f.payments.length ? f.payments[0].date : '' };
  });
}

/**
 * يومياً الساعة 5 مساءً: إشعار وليّ الأمر إن كان عليه رصيد متأخر، مرة كل feeRemindDays يوماً على الأكثر،
 * وملخص للمدير والمحاسب بعدد المتأخرين ومجموع المتأخر. (رسالة الواتساب يرسلها المدير من التطبيق بزر جاهز.)
 */
function feeJob() {
  const s = readSettings_();
  if (s.feeReminders === 'off' || s.status === 'archived') return 0;
  const today = todayIso_();
  if (!isWork_(today)) return 0;
  const every = Math.max(1, num_(s.feeRemindDays) || FEE_REMIND_DEFAULT_DAYS);
  const cur = s.currency || 'ر.ق';
  const late = feeStatusAll_().filter(function (f) { return f.balance > 0; });
  const subs = readPush_().filter(function (p) { return !num_(p.deleted); });
  if (!subs.length) return 0;
  const props = PropertiesService.getScriptProperties();
  const sent = JSON.parse(props.getProperty('FEE_NOTIFIED') || '{}');
  const now = Date.now(), DAY = 86400000;
  const items = [];
  const lateMap = {}; late.forEach(function (f) { lateMap[f.studentId] = f; });
  subs.forEach(function (sub) {
    if (sub.role === 'student') {
      const f = lateMap[sub.ownerId];
      if (!f || (sent[f.studentId] && now - sent[f.studentId] < every * DAY - 3600000)) return;
      items.push({ sub: sub, msg: { title: 'تذكير بالرسوم — ' + f.name, body: 'المتبقي: ' + f.balance + ' ' + cur + '\nيمكنك مراجعة التفاصيل في صفحة الطالب.', url: '#/parent' } });
    } else if ((sub.role === 'director' || sub.role === 'accountant') && late.length) {
      const total = late.reduce(function (a, f) { return a + f.balance; }, 0);
      items.push({ sub: sub, msg: { title: 'الرسوم المتأخرة', body: late.length + ' طالباً عليهم رسوم متأخرة، بمجموع ' + Math.round(total) + ' ' + cur + '.', url: '#/fees' } });
    }
  });
  items.forEach(function (it) { if (it.sub.role === 'student') sent[it.sub.ownerId] = now; });
  Object.keys(sent).forEach(function (k) { if (!lateMap[k]) delete sent[k]; }); // من سدّد يُحذف من القائمة
  props.setProperty('FEE_NOTIFIED', JSON.stringify(sent));
  return items.length ? sendPush_(items).sent : 0;
}

/* ============================== الصيانة: نسخ احتياطي وأرشفة ============================== */

/** أسبوعياً (فجر الجمعة): نسخة احتياطية كاملة في Drive، ثم ترحيل السجلات القديمة إلى ملف الأرشيف. */
function maintenanceJob() {
  const out = { at: Date.now() };
  try { out.backup = !!backupNow_(); } catch (err) { out.backupError = String(err && err.message || err); }
  try { out.archived = archiveOld_(); } catch (err) { out.archiveError = String(err && err.message || err); }
  PropertiesService.getScriptProperties().setProperty('MAINT_LAST', JSON.stringify(out));
  showOnce_('الصيانة: نسخة احتياطية ' + (out.backup ? 'تمت' : 'تعذرت ' + (out.backupError || '')) + ' · رُحّل ' + (out.archived || 0) + ' سجلاً للأرشيف' + (out.archiveError ? ' (خطأ: ' + out.archiveError + ')' : ''));
  return out;
}

function sectionLabel_() { return readSettings_().section === 'girls' ? 'بنات' : 'بنين'; }

function backupFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('BACKUP_FOLDER');
  if (id) { try { return DriveApp.getFolderById(id); } catch (err) { /* حُذف المجلد: يُنشأ من جديد */ } }
  const f = DriveApp.createFolder('جسر — نسخ احتياطية وأرشيف — ' + sectionLabel_() + ' — ' + (readSettings_().batch || ''));
  props.setProperty('BACKUP_FOLDER', f.getId());
  return f;
}

/** نسخة كاملة من ملف القسم، مع الإبقاء على آخر BACKUPS_KEEP نسخ فقط. */
function backupNow_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const folder = backupFolder_();
  const prefix = ss.getName() + ' — نسخة ';
  const copy = DriveApp.getFileById(ss.getId()).makeCopy(prefix + todayIso_(), folder);
  const files = [];
  const it = folder.getFiles();
  while (it.hasNext()) { const f = it.next(); if (f.getName().indexOf(prefix) === 0) files.push(f); }
  files.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
  files.slice(BACKUPS_KEEP).forEach(function (f) { f.setTrashed(true); });
  return copy.getId();
}

function archiveSheet_(need) {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('ARCHIVE_ID');
  let ss = null;
  if (id) { try { ss = SpreadsheetApp.openById(id); } catch (err) { ss = null; } }
  if (ss) { const sh0 = ss.getSheetByName('Entries'); if (sh0 && sh0.getLastRow() + need > ARCHIVE_MAX_ROWS) ss = null; }
  if (!ss) {
    const n = num_(props.getProperty('ARCHIVE_N')) + 1;
    ss = SpreadsheetApp.create('جسر — أرشيف السجلات — ' + sectionLabel_() + ' — ' + (readSettings_().batch || '') + (n > 1 ? ' (' + n + ')' : ''));
    const sh = ss.getSheets()[0];
    sh.setName('Entries');
    ensureSheet_(ss, 'Entries', SHEETS.Entries);
    try { DriveApp.getFileById(ss.getId()).moveTo(backupFolder_()); } catch (err) { /* يبقى في جذر Drive */ }
    props.setProperty('ARCHIVE_ID', ss.getId());
    props.setProperty('ARCHIVE_N', String(n));
  }
  return ss.getSheetByName('Entries');
}

/**
 * يرحّل التسميعات المنجزة الأقدم من ARCHIVE_AFTER_DAYS إلى ملف الأرشيف، ويحذف الصفوف المحذوفة القديمة،
 * حتى يبقى ملف القسم بعيداً عن حد 10 ملايين خلية. الأجهزة تحتفظ بنسختها المحلية كما هي.
 */
function archiveOld_() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(60000)) throw new Error('BUSY');
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh = ss.getSheetByName('Entries');
    const H = SHEETS.Entries;
    // قراءة أربعة أعمدة فقط للفرز، لا الورقة كاملة
    const c = readColumns_(sh, H, ['date', 'attendance', 'deleted', 'updatedAt']);
    const cutoff = addDaysIso_(todayIso_(), -ARCHIVE_AFTER_DAYS), delCut = Date.now() - 30 * 86400000;
    const archRows = [], dropRows = [];
    c.date.forEach(function (d, i) {
      const date = d instanceof Date ? Utilities.formatDate(d, TZ, 'yyyy-MM-dd') : String(d);
      if (num_(c.deleted[i])) { if (num_(c.updatedAt[i]) < delCut) dropRows.push(i + 2); return; } // المحذوف القديم يُسقط
      if (DONE_ATT[String(c.attendance[i])] && date && date < cutoff) archRows.push(i + 2);
    });
    if (!archRows.length && !dropRows.length) return 0;
    if (archRows.length) {
      const vals = readRows_(sh, H, archRows).map(function (o) { return H.map(function (h) { return o[h] === null || o[h] === undefined ? '' : String(o[h]); }); });
      const a = archiveSheet_(vals.length);
      const rg = a.getRange(Math.max(a.getLastRow(), 1) + 1, 1, vals.length, H.length);
      rg.setNumberFormat('@');
      rg.setValues(vals);
    }
    // حذف الصفوف كتلاً متصلة من الأسفل إلى الأعلى (السجلات القديمة متجاورة غالباً في أعلى الورقة)
    const all = archRows.concat(dropRows).sort(function (a, b) { return b - a; });
    let i = 0;
    while (i < all.length) {
      let j = i;
      while (j + 1 < all.length && all[j + 1] === all[j] - 1) j++;
      sh.deleteRows(all[j], j - i + 1);
      i = j + 1;
    }
    return archRows.length;
  } finally { lock.releaseLock(); }
}

/* ---------- التشفير: ECDSA P-256 لتوقيع VAPID (ES256) ---------- */

const EC_ = (function () {
  const B = function (h) { return BigInt('0x' + h); };
  const p = B('ffffffff00000001000000000000000000000000ffffffffffffffffffffffff');
  const n = B('ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
  const G = { x: B('6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'), y: B('4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5'), z: BigInt(1) };
  const Z = BigInt(0), ONE = BigInt(1), TWO = BigInt(2), THREE = BigInt(3), FOUR = BigInt(4), EIGHT = BigInt(8);
  const md = function (a, m) { const r = a % m; return r < Z ? r + m : r; };
  const inv = function (a, m) { let t = Z, nt = ONE, r = m, nr = md(a, m); while (nr !== Z) { const q = r / nr; let x = t - q * nt; t = nt; nt = x; x = r - q * nr; r = nr; nr = x; } return md(t, m); };
  const dbl = function (P) {
    if (!P || P.y === Z) return null;
    const d = md(P.z * P.z, p), g = md(P.y * P.y, p), b = md(P.x * g, p);
    const al = md(THREE * (P.x - d) * (P.x + d), p);
    const x3 = md(al * al - EIGHT * b, p);
    const z3 = md((P.y + P.z) * (P.y + P.z) - g - d, p);
    const y3 = md(al * (FOUR * b - x3) - EIGHT * g * g, p);
    return { x: x3, y: y3, z: z3 };
  };
  const add = function (P, Q) {
    if (!P) return Q; if (!Q) return P;
    const z1 = md(P.z * P.z, p), z2 = md(Q.z * Q.z, p);
    const u1 = md(P.x * z2, p), u2 = md(Q.x * z1, p), s1 = md(P.y * Q.z * z2, p), s2 = md(Q.y * P.z * z1, p);
    if (u1 === u2) return s1 === s2 ? dbl(P) : null;
    const h = md(u2 - u1, p), r = md(s2 - s1, p), h2 = md(h * h, p), h3 = md(h * h2, p), uh = md(u1 * h2, p);
    const x3 = md(r * r - h3 - TWO * uh, p);
    return { x: x3, y: md(r * (uh - x3) - s1 * h3, p), z: md(h * P.z * Q.z, p) };
  };
  const mul = function (k, P) { let R = null; const bits = k.toString(2); for (let i = 0; i < bits.length; i++) { R = dbl(R); if (bits.charAt(i) === '1') R = add(R, P); } return R; };
  const aff = function (P) { const zi = inv(P.z, p), z2 = md(zi * zi, p); return { x: md(P.x * z2, p), y: md(P.y * z2 * zi, p) }; };
  return { n: n, G: G, mul: mul, aff: aff, inv: inv, md: md, Z: Z, ONE: ONE };
})();

function b2n_(bytes) { let h = ''; for (let i = 0; i < bytes.length; i++) { const v = (bytes[i] + 256) % 256; h += (v < 16 ? '0' : '') + v.toString(16); } return BigInt('0x' + (h || '0')); }
function n2b_(x, len) { let h = x.toString(16); while (h.length < len * 2) h = '0' + h; const out = []; for (let i = 0; i < len; i++) { const v = parseInt(h.substr(i * 2, 2), 16); out.push(v > 127 ? v - 256 : v); } return out; }
const b64u_ = function (x) { return Utilities.base64EncodeWebSafe(x).replace(/=+$/, ''); };

/** مفاتيح VAPID: تُولَّد مرة واحدة وتُحفظ في خصائص السكربت. */
function vapid_() {
  const props = PropertiesService.getScriptProperties();
  let d = props.getProperty('VAPID_D'), pub = props.getProperty('VAPID_PUB');
  if ((!d || !pub) && SHARED_VAPID && SHARED_VAPID.d) { // القسمان يستخدمان المفتاح نفسه ليعمل اشتراك واحد على الجهاز مع القسمين
    d = SHARED_VAPID.d; pub = SHARED_VAPID.pub;
    props.setProperty('VAPID_D', d); props.setProperty('VAPID_PUB', pub);
  }
  if (!d || !pub) {
    const seed = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid() + Date.now(), Utilities.Charset.UTF_8);
    const dn = EC_.md(b2n_(seed), EC_.n - EC_.ONE) + EC_.ONE;
    const Q = EC_.aff(EC_.mul(dn, EC_.G));
    d = dn.toString(16);
    pub = b64u_([4].concat(n2b_(Q.x, 32), n2b_(Q.y, 32)));
    props.setProperty('VAPID_D', d);
    props.setProperty('VAPID_PUB', pub);
  }
  return { d: BigInt('0x' + d), pub: pub };
}

function es256Sign_(input) {
  const dn = vapid_().d, n = EC_.n;
  const hb = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, input, Utilities.Charset.UTF_8);
  const e = b2n_(hb), db = n2b_(dn, 32);
  for (let ctr = 0; ctr < 64; ctr++) {
    const k = EC_.md(b2n_(Utilities.computeHmacSha256Signature(hb.concat([ctr]), db)), n);
    if (k === EC_.Z) continue;
    const r = EC_.md(EC_.aff(EC_.mul(k, EC_.G)).x, n);
    if (r === EC_.Z) continue;
    const s = EC_.md(EC_.inv(k, n) * (e + r * dn), n);
    if (s === EC_.Z) continue;
    return n2b_(r, 32).concat(n2b_(s, 32));
  }
  throw new Error('sign failed');
}

function vapidJwt_(aud) {
  const cache = CacheService.getScriptCache();
  const ck = 'jwt_' + hash_(aud).slice(0, 16);
  const hit = cache.get(ck);
  if (hit) return hit;
  const head = b64u_(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u_(JSON.stringify({ aud: aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: APP_URL }));
  const jwt = head + '.' + body + '.' + b64u_(es256Sign_(head + '.' + body));
  cache.put(ck, jwt, 11 * 3600);
  return jwt;
}

/* ============================== أدوات الأوراق ============================== */

function ensureSheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  const maxC0 = sh.getMaxColumns();
  if (maxC0 < headers.length) sh.insertColumnsAfter(maxC0, headers.length - maxC0);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.setFrozenRows(1);
  } else {
    // ترقية: إضافة عناوين الأعمدة الجديدة في آخر الورقة
    const cur = sh.getRange(1, 1, 1, headers.length).getValues()[0];
    if (cur.some(function (v, i) { return String(v) !== headers[i]; })) sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
  const maxC = sh.getMaxColumns();
  if (maxC > headers.length) sh.deleteColumns(headers.length + 1, maxC - headers.length);
  const keep = Math.max(sh.getLastRow(), 2);
  const maxR = sh.getMaxRows();
  if (maxR > keep) sh.deleteRows(keep + 1, maxR - keep);
  sh.getRange(1, 1, sh.getMaxRows(), headers.length).setNumberFormat('@');
  return sh;
}

function readAll_(name) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) return [];
  const headers = SHEETS[name];
  const n = sh.getLastRow() - 1;
  if (n <= 0) return [];
  const w = Math.min(headers.length, sh.getMaxColumns());
  return sh.getRange(2, 1, n, w).getValues().map(function (v) { return toObj_(headers, v); });
}

function readColumns_(sh, headers, names) {
  const out = {};
  const n = sh ? sh.getLastRow() - 1 : 0;
  names.forEach(function (c) {
    out[c] = n > 0 ? sh.getRange(2, headers.indexOf(c) + 1, n, 1).getValues().map(function (r) { return r[0]; }) : [];
  });
  return out;
}

function readRows_(sh, headers, rowNums) {
  if (!rowNums.length) return [];
  const sorted = rowNums.slice().sort(function (a, b) { return a - b; });
  const GAP = 50, MAX_BLOCK = 5000;
  const got = {};
  let i = 0;
  while (i < sorted.length) {
    const start = sorted[i];
    let end = start, j = i;
    while (j + 1 < sorted.length && sorted[j + 1] - end <= GAP && sorted[j + 1] - start < MAX_BLOCK) { j++; end = sorted[j]; }
    const vals = sh.getRange(start, 1, end - start + 1, headers.length).getValues();
    for (let k = i; k <= j; k++) got[sorted[k]] = toObj_(headers, vals[sorted[k] - start]);
    i = j + 1;
  }
  return rowNums.map(function (r) { return got[r]; });
}

function toObj_(headers, vals) {
  const o = {};
  headers.forEach(function (h, i) {
    let v = vals[i];
    if (v === undefined) v = '';
    if (v instanceof Date) v = Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
    if (typeof v === 'string' && v.charAt(0) === "'") v = v.slice(1);
    o[h] = NUMERIC[h] ? (v === '' || v === null ? null : Number(v)) : (v === null ? '' : String(v));
  });
  return o;
}

function publicRow_(name, r) {
  const o = {};
  Object.keys(r).forEach(function (k) { if (!HIDDEN_FIELDS[k]) o[k] = r[k]; });
  if (name === 'Students') { o.hasAccess = r.accessHash ? 1 : 0; o.hasParentPass = r.parentPassHash ? 1 : 0; }
  if (name === 'Staff') o.hasPass = r.passHash ? 1 : 0;
  return o;
}

function mapById_(list) { const m = {}; list.forEach(function (r) { m[r.id] = r; }); return m; }

function readSettings_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Settings');
  const s = {};
  if (!sh || sh.getLastRow() < 2) return s;
  sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) { if (r[0] !== '') s[String(r[0])] = String(r[1]); });
  return s;
}

function writeSetting_(key, value) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName('Settings');
  if (!sh) sh = ensureSheet_(ss, 'Settings', ['key', 'value']);
  const n = sh.getLastRow() - 1;
  const keys = n > 0 ? sh.getRange(2, 1, n, 1).getValues().map(function (r) { return String(r[0]); }) : [];
  const i = keys.indexOf(key);
  const row = i >= 0 ? i + 2 : sh.getLastRow() + 1;
  const rg = sh.getRange(row, 1, 1, 2);
  rg.setNumberFormat('@');
  rg.setValues([[key, String(value)]]);
}

function publicSettings_(s) {
  const o = {};
  SETTINGS_PUBLIC.forEach(function (k) { if (s[k] !== undefined) o[k] = s[k]; });
  return o;
}

function touchStaff_(staffId) {
  try {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Staff');
    const headers = SHEETS.Staff;
    const ids = readColumns_(sh, headers, ['id']).id.map(String);
    const i = ids.indexOf(staffId);
    if (i >= 0) sh.getRange(i + 2, headers.indexOf('lastSyncAt') + 1).setValue(String(Date.now()));
  } catch (err) { /* غير حرج */ }
}

/* ============================== أدوات عامة ============================== */

function nextServerAt_() {
  const props = PropertiesService.getScriptProperties();
  const last = num_(props.getProperty('LAST_SERVER_AT'));
  const t = Math.max(Date.now(), last + 1);
  props.setProperty('LAST_SERVER_AT', String(t));
  return t;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return { ok: false, error: 'BUSY' };
  try { return fn(); } finally { lock.releaseLock(); }
}

function clean_(v, max) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return v ? '1' : '0';
  let s = String(v).slice(0, max || MAX_TEXT);
  if (/^[=+@]/.test(s)) s = "'" + s;
  return s;
}

function num_(v) { const n = Number(v); return isFinite(n) ? n : 0; }

function hash_(token) {
  const salt = PropertiesService.getScriptProperties().getProperty('SALT') || '';
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + String(token), Utilities.Charset.UTF_8);
  return bytes.map(function (b) { const x = (b < 0 ? b + 256 : b).toString(16); return x.length === 1 ? '0' + x : x; }).join('');
}

function newToken_(prefix) {
  const raw = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toUpperCase();
  return prefix + '-' + raw.slice(0, 4) + '-' + raw.slice(4, 8) + '-' + raw.slice(8, 12) + '-' + raw.slice(12, 16);
}

function showOnce_(msg) {
  Logger.log(msg);
  try { console.log(msg); } catch (err) { /* لا شيء */ }
  try { SpreadsheetApp.getActiveSpreadsheet().toast(msg, 'جسر', 60); } catch (err) { /* لا شيء */ }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
