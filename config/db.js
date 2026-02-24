const mysql = require('mysql2/promise');

const DB_CONFIG = {
  host: '127.0.0.1',
  port: 3306,
  user: 'root',
  password: '',
  connectTimeout: 10000
};

const DB_NAME = 'to_do_list';

// Pool utama (akan di-set setelah initDatabase)
let pool = null;

async function initDatabase() {
  // 1. Koneksi tanpa database dulu untuk membuat database jika belum ada
  let tempConn;
  try {
    tempConn = await mysql.createConnection(DB_CONFIG);
    console.log('✅ Koneksi ke MySQL berhasil');

    // Buat database jika belum ada
    await tempConn.execute(`CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\``);
    console.log(`✅ Database '${DB_NAME}' siap`);
    await tempConn.end();
  } catch (err) {
    console.error('❌ Gagal koneksi ke MySQL:', err.code, '-', err.message);
    console.error('   Pastikan MySQL/MariaDB sudah berjalan (XAMPP > Start MySQL)');
    if (tempConn) await tempConn.end().catch(() => { });
    process.exit(1);
  }

  // 2. Buat pool dengan database
  pool = mysql.createPool({
    ...DB_CONFIG,
    database: DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
  });

  // 3. Buat tabel jika belum ada
  try {
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        username VARCHAR(50) UNIQUE NOT NULL,
        email VARCHAR(100) UNIQUE NOT NULL,
        password VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
    console.log('✅ Tabel users siap');

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS todos (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        text VARCHAR(500) NOT NULL,
        schedule_day TINYINT DEFAULT NULL,
        start_time VARCHAR(10) DEFAULT NULL,
        duration INT DEFAULT NULL,
        end_time VARCHAR(10) DEFAULT NULL,
        description VARCHAR(500) DEFAULT NULL,
        detail TEXT DEFAULT NULL,
        completed BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // Add columns if they don't exist (for existing tables)
    const columnsToAdd = [
      { name: 'schedule_day', definition: 'TINYINT DEFAULT NULL AFTER text' },
      { name: 'start_time', definition: 'VARCHAR(10) DEFAULT NULL AFTER schedule_day' },
      { name: 'duration', definition: 'INT DEFAULT NULL AFTER start_time' },
      { name: 'end_time', definition: 'VARCHAR(10) DEFAULT NULL AFTER duration' },
      { name: 'description', definition: 'VARCHAR(500) DEFAULT NULL AFTER end_time' },
      { name: 'detail', definition: 'TEXT DEFAULT NULL AFTER description' }
    ];

    for (const col of columnsToAdd) {
      try {
        await pool.execute(`ALTER TABLE todos ADD COLUMN ${col.name} ${col.definition}`);
        console.log(`  ✅ Kolom ${col.name} ditambahkan`);
      } catch (e) {
        if (e.code !== 'ER_DUP_FIELDNAME') throw e;
        // Column already exists, skip
      }
    }

    // Migrate old schedule_date -> schedule_day if schedule_date still exists
    try {
      // Convert existing schedule_date to schedule_day (DAYOFWEEK: 1=Sun..7=Sat -> JS: 0=Sun..6=Sat)
      await pool.execute('UPDATE todos SET schedule_day = DAYOFWEEK(schedule_date) - 1 WHERE schedule_date IS NOT NULL AND (schedule_day IS NULL)');
      console.log('  ✅ Data schedule_date berhasil dikonversi ke schedule_day');
      // Now drop the old column
      await pool.execute('ALTER TABLE todos DROP COLUMN schedule_date');
      console.log('  ✅ Kolom schedule_date (lama) dihapus');
    } catch (e) {
      // Column doesn't exist or already dropped, skip
    }

    console.log('✅ Tabel todos siap');

    // Create todo_completions table for per-date completion tracking
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS todo_completions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        todo_id INT NOT NULL,
        user_id INT NOT NULL,
        completion_date DATE NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_completion (todo_id, completion_date),
        FOREIGN KEY (todo_id) REFERENCES todos(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
    console.log('✅ Tabel todo_completions siap');

    // Add theme columns to users table
    const userColsToAdd = [
      { name: 'theme_type', definition: "VARCHAR(10) DEFAULT 'theme' AFTER password" },
      { name: 'theme_value', definition: "VARCHAR(500) DEFAULT '0' AFTER theme_type" }
    ];
    for (const col of userColsToAdd) {
      try {
        await pool.execute(`ALTER TABLE users ADD COLUMN ${col.name} ${col.definition}`);
        console.log(`  ✅ Kolom users.${col.name} ditambahkan`);
      } catch (e) {
        if (e.code !== 'ER_DUP_FIELDNAME') throw e;
      }
    }
    console.log('✅ Kolom tema user siap');
  } catch (err) {
    console.error('❌ Gagal membuat tabel:', err.code, '-', err.message);
    process.exit(1);
  }

  return pool;
}

function getPool() {
  if (!pool) {
    throw new Error('Database belum diinisialisasi. Panggil initDatabase() terlebih dahulu.');
  }
  return pool;
}

module.exports = { initDatabase, getPool };
