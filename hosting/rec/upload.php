<?php
/* POST from the dialer app: multipart "file" + lead_id, lead_name, phone, call_at, by.
   Saves to ~/techmanic-recordings/YYYY-MM/ and returns {ok, file}. */
require __DIR__ . '/_auth.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') rec_json(405, ['error' => 'POST only']);
$who = rec_user();

if (empty($_FILES['file']) || $_FILES['file']['error'] !== UPLOAD_ERR_OK) {
    $err = $_FILES['file']['error'] ?? -1;
    rec_json(400, ['error' => $err === UPLOAD_ERR_INI_SIZE || $err === UPLOAD_ERR_FORM_SIZE ? 'File too big for the server' : 'No file received']);
}
$f = $_FILES['file'];
if ($f['size'] <= 0 || $f['size'] > 80 * 1024 * 1024) rec_json(400, ['error' => 'File size not allowed']);

$ext = strtolower(pathinfo($f['name'] ?? '', PATHINFO_EXTENSION));
if (!in_array($ext, ['m4a', 'mp3', 'amr', '3gp', 'aac', 'wav', 'ogg', 'opus', 'mp4'], true)) rec_json(400, ['error' => 'Not an audio file']);

$lead = preg_replace('/[^A-Za-z0-9-]/', '', $_POST['lead_id'] ?? '');
if ($lead === '') rec_json(400, ['error' => 'Missing lead']);
$when = strtotime($_POST['call_at'] ?? '') ?: time();

$month = date('Y-m', $when);
$dir = rec_store_dir() . '/' . $month;
if (!is_dir($dir) && !mkdir($dir, 0700, true)) rec_json(500, ['error' => 'Server folder not writable']);
$base = date('Ymd-His', $when) . '_' . substr($lead, 0, 36) . '_' . bin2hex(random_bytes(4)) . '.' . $ext;
if (!move_uploaded_file($f['tmp_name'], $dir . '/' . $base)) rec_json(500, ['error' => 'Could not save the file']);
@chmod($dir . '/' . $base, 0600);

/* a small record next to it: who, which lead, which call */
$meta = [
    'lead_id' => $lead,
    'lead_name' => mb_substr((string)($_POST['lead_name'] ?? ''), 0, 200),
    'phone' => preg_replace('/[^0-9+ ]/', '', $_POST['phone'] ?? ''),
    'call_at' => date('c', $when),
    'by' => mb_substr((string)($_POST['by'] ?? ''), 0, 80),
    'uploaded_by' => $who,
    'uploaded_at' => date('c'),
    'original_name' => mb_substr(basename((string)$f['name']), 0, 200),
    'size' => $f['size'],
];
@file_put_contents($dir . '/' . $base . '.json', json_encode($meta, JSON_PRETTY_PRINT));

rec_json(200, ['ok' => true, 'file' => $month . '/' . $base]);
