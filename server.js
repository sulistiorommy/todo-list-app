const express = require('express');
const path = require('path');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const fs = require('fs');

const { initDatabase, getPool } = require('./config/db');
const requireAuth = require('./middleware/auth');

// Multer config for theme image uploads
const uploadDir = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir),
    filename: (req, file, cb) => cb(null, 'theme_' + req.session.userId + '_' + Date.now() + path.extname(file.originalname))
});
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });

const app = express();
const PORT = 3000;

// Middleware
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// Session
app.use(session({
    secret: 'todolist-secret-key-2026',
    resave: false,
    saveUninitialized: false,
    cookie: {
        maxAge: 24 * 60 * 60 * 1000 // 24 jam
    }
}));

// ============================================================
// AUTH ROUTES
// ============================================================

// GET /login - Halaman login
app.get('/login', (req, res) => {
    if (req.session.userId) {
        return res.redirect('/');
    }
    res.render('login', { error: null, success: null });
});

// POST /login - Proses login
app.post('/login', async (req, res) => {
    const { username, password } = req.body;

    if (!username || !password) {
        return res.render('login', { error: 'Username dan password harus diisi.', success: null });
    }

    try {
        const pool = getPool();
        const [rows] = await pool.execute('SELECT * FROM users WHERE username = ?', [username]);

        if (rows.length === 0) {
            return res.render('login', { error: 'Username atau password salah.', success: null });
        }

        const user = rows[0];
        const isMatch = await bcrypt.compare(password, user.password);

        if (!isMatch) {
            return res.render('login', { error: 'Username atau password salah.', success: null });
        }

        // Set session
        req.session.userId = user.id;
        req.session.username = user.username;
        req.session.email = user.email;
        req.session.themeType = user.theme_type || 'theme';
        req.session.themeValue = user.theme_value || '0';

        res.redirect('/');
    } catch (err) {
        console.error('Login error:', err.code, err.message);
        res.render('login', { error: 'Terjadi kesalahan server. Silakan coba lagi.', success: null });
    }
});

// GET /register - Halaman daftar
app.get('/register', (req, res) => {
    if (req.session.userId) {
        return res.redirect('/');
    }
    res.render('register', { error: null });
});

// POST /register - Proses registrasi
app.post('/register', async (req, res) => {
    console.log('--- Register attempt ---');
    console.log('Body:', JSON.stringify(req.body));

    const { username, email, password, confirmPassword } = req.body;

    // Validasi
    if (!username || !email || !password || !confirmPassword) {
        console.log('Validation failed: missing fields');
        return res.render('register', { error: 'Semua field harus diisi.' });
    }

    if (username.length < 3) {
        return res.render('register', { error: 'Username minimal 3 karakter.' });
    }

    if (password.length < 6) {
        return res.render('register', { error: 'Password minimal 6 karakter.' });
    }

    if (password !== confirmPassword) {
        return res.render('register', { error: 'Konfirmasi password tidak cocok.' });
    }

    try {
        const pool = getPool();

        // Cek apakah username sudah dipakai
        const [existingUser] = await pool.execute(
            'SELECT id FROM users WHERE username = ? OR email = ?',
            [username, email]
        );

        if (existingUser.length > 0) {
            return res.render('register', { error: 'Username atau email sudah terdaftar.' });
        }

        // Hash password
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        // Insert user
        await pool.execute(
            'INSERT INTO users (username, email, password) VALUES (?, ?, ?)',
            [username, email, hashedPassword]
        );

        console.log('✅ User registered successfully:', username);
        res.render('login', { error: null, success: 'Akun berhasil dibuat! Silakan login.' });
    } catch (err) {
        console.error('❌ Register error:', err.code, err.errno, err.message);
        console.error('   Full error:', err);

        let errorMsg = 'Terjadi kesalahan server. Silakan coba lagi.';
        if (err.code === 'ER_DUP_ENTRY') {
            errorMsg = 'Username atau email sudah terdaftar.';
        } else if (err.code === 'ECONNREFUSED' || err.code === 'PROTOCOL_CONNECTION_LOST') {
            errorMsg = 'Tidak dapat terhubung ke database. Pastikan MySQL berjalan.';
        } else if (err.code === 'ER_NO_SUCH_TABLE') {
            errorMsg = 'Tabel users belum ada. Restart server untuk membuat tabel otomatis.';
        }
        res.render('register', { error: errorMsg });
    }
});

// GET /logout - Logout
app.get('/logout', (req, res) => {
    req.session.destroy((err) => {
        if (err) {
            console.error('Logout error:', err);
        }
        res.redirect('/login');
    });
});

// ============================================================
// TODO ROUTES (Protected)
// ============================================================

// GET / - Halaman utama to-do list (dengan filter hari)
app.get('/', requireAuth, async (req, res) => {
    // Default ke tanggal hari ini (dari query client, berdasarkan timezone perangkat)
    const today = new Date();
    const todayStr = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
    const selectedDate = req.query.date || todayStr;

    // Hitung hari dalam minggu dari tanggal yang dipilih (0=Minggu, 1=Senin, ... 6=Sabtu)
    const selDateObj = new Date(selectedDate + 'T00:00:00');
    const selectedDay = selDateObj.getDay();

    try {
        const pool = getPool();
        // LEFT JOIN dengan todo_completions untuk cek status per tanggal
        const [todos] = await pool.execute(
            `SELECT t.*, 
                    CASE WHEN tc.id IS NOT NULL THEN 1 ELSE 0 END AS completed
             FROM todos t
             LEFT JOIN todo_completions tc ON t.id = tc.todo_id AND tc.completion_date = ?
             WHERE t.user_id = ? AND t.schedule_day = ?
             ORDER BY t.start_time ASC, t.created_at DESC`,
            [selectedDate, req.session.userId, selectedDay]
        );

        res.render('index', {
            todos,
            selectedDate,
            user: {
                username: req.session.username,
                email: req.session.email
            },
            themeType: req.session.themeType || 'theme',
            themeValue: req.session.themeValue || '0'
        });
    } catch (err) {
        console.error('Fetch todos error:', err.code, err.message);
        res.render('index', {
            todos: [],
            selectedDate,
            user: {
                username: req.session.username,
                email: req.session.email
            },
            themeType: req.session.themeType || 'theme',
            themeValue: req.session.themeValue || '0'
        });
    }
});

// POST /api/save-theme - Simpan preferensi tema user
app.post('/api/save-theme', requireAuth, upload.single('bgImage'), async (req, res) => {
    try {
        const pool = getPool();
        let themeType = req.body.themeType || 'theme';
        let themeValue = req.body.themeValue || '0';
        console.log('💾 Save theme:', { themeType, themeValue, hasFile: !!req.file, userId: req.session.userId });

        // If image was uploaded, save the file path
        if (req.file) {
            themeType = 'image';
            themeValue = '/uploads/' + req.file.filename;
        }

        await pool.execute(
            'UPDATE users SET theme_type = ?, theme_value = ? WHERE id = ?',
            [themeType, themeValue, req.session.userId]
        );

        // Update session
        req.session.themeType = themeType;
        req.session.themeValue = themeValue;

        res.json({ ok: true, themeType, themeValue });
    } catch (err) {
        console.error('Save theme error:', err.message);
        res.status(500).json({ ok: false, error: 'Gagal menyimpan tema' });
    }
});

// POST /add - Tambah tugas baru
app.post('/add', requireAuth, async (req, res) => {
    const { task, startTime, duration, endTime, description, detail, scheduleDay, returnDate } = req.body;
    const dayToSave = (scheduleDay !== undefined && scheduleDay !== '') ? parseInt(scheduleDay) : new Date().getDay();
    if (task && task.trim() !== '') {
        try {
            const pool = getPool();
            await pool.execute(
                'INSERT INTO todos (user_id, text, schedule_day, start_time, duration, end_time, description, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                [
                    req.session.userId,
                    task.trim(),
                    dayToSave,
                    startTime || null,
                    duration ? parseInt(duration) : null,
                    endTime || null,
                    description ? description.trim() : null,
                    detail ? detail.trim() : null
                ]
            );
        } catch (err) {
            console.error('Add todo error:', err.code, err.message);
        }
    }
    res.redirect(returnDate ? '/?date=' + returnDate : '/');
});

// POST /toggle/:id - Toggle status tugas (per tanggal)
app.post('/toggle/:id', requireAuth, async (req, res) => {
    const id = parseInt(req.params.id);
    const returnDate = req.body.returnDate || '';
    // Gunakan returnDate sebagai tanggal completion, fallback ke hari ini
    const today = new Date();
    const todayStr = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
    const completionDate = returnDate || todayStr;
    try {
        const pool = getPool();
        // Cek apakah sudah ada completion untuk tanggal ini
        const [existing] = await pool.execute(
            'SELECT id FROM todo_completions WHERE todo_id = ? AND completion_date = ?',
            [id, completionDate]
        );
        if (existing.length > 0) {
            // Sudah completed -> hapus (un-check)
            await pool.execute(
                'DELETE FROM todo_completions WHERE todo_id = ? AND completion_date = ?',
                [id, completionDate]
            );
        } else {
            // Belum completed -> tambah (check)
            await pool.execute(
                'INSERT INTO todo_completions (todo_id, user_id, completion_date) VALUES (?, ?, ?)',
                [id, req.session.userId, completionDate]
            );
        }
    } catch (err) {
        console.error('Toggle todo error:', err.code, err.message);
    }
    res.redirect(returnDate ? '/?date=' + returnDate : '/');
});

// POST /delete/:id - Hapus tugas
app.post('/delete/:id', requireAuth, async (req, res) => {
    const id = parseInt(req.params.id);
    const returnDate = req.body.returnDate || '';
    try {
        const pool = getPool();
        await pool.execute(
            'DELETE FROM todos WHERE id = ? AND user_id = ?',
            [id, req.session.userId]
        );
    } catch (err) {
        console.error('Delete todo error:', err.code, err.message);
    }
    res.redirect(returnDate ? '/?date=' + returnDate : '/');
});

// POST /edit/:id - Edit tugas
app.post('/edit/:id', requireAuth, async (req, res) => {
    const id = parseInt(req.params.id);
    const { task, startTime, duration, endTime, description, detail, scheduleDay, returnDate } = req.body;
    if (task && task.trim() !== '') {
        try {
            const pool = getPool();
            await pool.execute(
                'UPDATE todos SET text = ?, schedule_day = ?, start_time = ?, duration = ?, end_time = ?, description = ?, detail = ? WHERE id = ? AND user_id = ?',
                [
                    task.trim(),
                    (scheduleDay !== undefined && scheduleDay !== '') ? parseInt(scheduleDay) : null,
                    startTime || null,
                    duration ? parseInt(duration) : null,
                    endTime || null,
                    description ? description.trim() : null,
                    detail ? detail.trim() : null,
                    id,
                    req.session.userId
                ]
            );
        } catch (err) {
            console.error('Edit todo error:', err.code, err.message);
        }
    }
    res.redirect(returnDate ? '/?date=' + returnDate : '/');
});

// ============================================================
// PROGRESS & STATISTICS
// ============================================================

// GET /progress - Halaman statistik progress
app.get('/progress', requireAuth, async (req, res) => {
    const today = new Date();
    const todayStr = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
    const todayDay = today.getDay(); // 0=Minggu, 1=Senin, ... 6=Sabtu

    try {
        const pool = getPool();

        // ============ 1. STATISTIK HARIAN ============
        // Total tugas untuk hari ini + status completion per tanggal hari ini
        const [dailyRows] = await pool.execute(
            `SELECT t.id,
                    CASE WHEN tc.id IS NOT NULL THEN 1 ELSE 0 END AS completed
             FROM todos t
             LEFT JOIN todo_completions tc ON t.id = tc.todo_id AND tc.completion_date = ?
             WHERE t.user_id = ? AND t.schedule_day = ?`,
            [todayStr, req.session.userId, todayDay]
        );
        const dailyTotal = dailyRows.length;
        const dailyCompleted = dailyRows.filter(r => r.completed).length;
        const dailyPercent = dailyTotal > 0 ? Math.round((dailyCompleted / dailyTotal) * 100) : 0;

        // ============ 2. STATISTIK MINGGUAN (7 hari terakhir) ============
        const [weeklyRows] = await pool.execute(
            `SELECT DATE_FORMAT(tc.completion_date, '%Y-%m-%d') AS date_label,
                    COUNT(*) AS count
             FROM todo_completions tc
             WHERE tc.user_id = ? AND tc.completion_date >= DATE_SUB(?, INTERVAL 6 DAY)
             GROUP BY tc.completion_date
             ORDER BY tc.completion_date ASC`,
            [req.session.userId, todayStr]
        );

        // Bangun array 7 hari lengkap (termasuk hari tanpa completion)
        const weeklyData = [];
        for (let i = 6; i >= 0; i--) {
            const d = new Date(today);
            d.setDate(d.getDate() - i);
            const ds = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
            const found = weeklyRows.find(r => r.date_label === ds);
            weeklyData.push({
                date: ds,
                label: String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0'),
                count: found ? found.count : 0
            });
        }

        // ============ 3. STATISTIK BULANAN (bulan ini) ============
        const monthStart = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-01';
        const [monthlyRows] = await pool.execute(
            `SELECT DATE_FORMAT(tc.completion_date, '%Y-%m-%d') AS date_label,
                    COUNT(*) AS count
             FROM todo_completions tc
             WHERE tc.user_id = ? AND tc.completion_date >= ? AND tc.completion_date <= ?
             GROUP BY tc.completion_date
             ORDER BY tc.completion_date ASC`,
            [req.session.userId, monthStart, todayStr]
        );

        // Bangun array hari-hari dalam bulan ini (sampai hari ini)
        const monthlyData = [];
        const dayInMonth = today.getDate();
        for (let i = 1; i <= dayInMonth; i++) {
            const ds = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(i).padStart(2, '0');
            const found = monthlyRows.find(r => r.date_label === ds);
            monthlyData.push({
                date: ds,
                label: String(i),
                count: found ? found.count : 0
            });
        }

        // Hitung total completion bulan ini
        const monthlyTotal = monthlyData.reduce((sum, d) => sum + d.count, 0);
        const weeklyTotal = weeklyData.reduce((sum, d) => sum + d.count, 0);

        res.render('progress', {
            daily: { total: dailyTotal, completed: dailyCompleted, percent: dailyPercent },
            weekly: { data: weeklyData, total: weeklyTotal },
            monthly: { data: monthlyData, total: monthlyTotal },
            chartDataJson: JSON.stringify({
                weeklyLabels: weeklyData.map(d => d.label),
                weeklyValues: weeklyData.map(d => d.count),
                monthlyLabels: monthlyData.map(d => d.label),
                monthlyValues: monthlyData.map(d => d.count)
            }),
            todayStr,
            user: {
                username: req.session.username,
                email: req.session.email
            },
            themeType: req.session.themeType || 'theme',
            themeValue: req.session.themeValue || '0'
        });
    } catch (err) {
        console.error('Progress error:', err.code, err.message);
        res.render('progress', {
            daily: { total: 0, completed: 0, percent: 0 },
            weekly: { data: [], total: 0 },
            monthly: { data: [], total: 0 },
            chartDataJson: JSON.stringify({
                weeklyLabels: [], weeklyValues: [],
                monthlyLabels: [], monthlyValues: []
            }),
            todayStr,
            user: {
                username: req.session.username,
                email: req.session.email
            },
            themeType: req.session.themeType || 'theme',
            themeValue: req.session.themeValue || '0'
        });
    }
});

// ============================================================
// ERROR HANDLER
// ============================================================
app.use((err, req, res, next) => {
    console.error('Unhandled error:', err);
    res.status(500).send('Internal Server Error');
});

// ============================================================
// START SERVER (setelah database siap)
// ============================================================
async function startServer() {
    try {
        await initDatabase();

        console.log('✅ Completion tracking per-tanggal aktif (reset otomatis setiap hari baru)');

        app.listen(PORT, () => {
            console.log(`✅ Server running at http://localhost:${PORT}`);
            console.log('   Buka browser dan akses URL di atas');
        });
    } catch (err) {
        console.error('❌ Gagal memulai server:', err.message);
        process.exit(1);
    }
}

startServer();
