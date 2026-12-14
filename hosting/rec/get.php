<?php
/* GET get.php?f=YYYY-MM/<file> with the CRM login in the Authorization header.
   Streams the recording (supports seeking). */
require __DIR__ . '/_auth.php';

rec_user();
$f = $_GET['f'] ?? '';
if (!preg_match('#^\d{4}-\d{2}/[0-9]{8}-[0-9]{6}_[A-Za-z0-9-]{1,36}_[0-9a-f]{8}\.(m4a|mp3|amr|3gp|aac|wav|ogg|opus|mp4)$#', $f, $m)) rec_json(400, ['error' => 'Bad file name']);
$path = rec_store_dir() . '/' . $f;
if (!is_file($path)) rec_json(404, ['error' => 'Recording not found']);

$types = ['m4a' => 'audio/mp4', 'mp4' => 'audio/mp4', 'mp3' => 'audio/mpeg', 'amr' => 'audio/amr', '3gp' => 'audio/3gpp', 'aac' => 'audio/aac', 'wav' => 'audio/wav', 'ogg' => 'audio/ogg', 'opus' => 'audio/ogg'];
$size = filesize($path);
header('Content-Type: ' . ($types[$m[1]] ?? 'application/octet-stream'));
header('Cache-Control: private, no-store');
header('Accept-Ranges: bytes');
header('Content-Disposition: inline; filename="' . basename($path) . '"');

$start = 0; $end = $size - 1;
if (isset($_SERVER['HTTP_RANGE']) && preg_match('/bytes=(\d*)-(\d*)/', $_SERVER['HTTP_RANGE'], $r)) {
    if ($r[1] !== '') $start = (int)$r[1];
    if ($r[2] !== '') $end = min((int)$r[2], $size - 1);
    if ($start > $end) { http_response_code(416); exit; }
    http_response_code(206);
    header("Content-Range: bytes $start-$end/$size");
}
header('Content-Length: ' . ($end - $start + 1));
$fh = fopen($path, 'rb');
fseek($fh, $start);
$left = $end - $start + 1;
while ($left > 0 && !feof($fh)) { $chunk = fread($fh, min(65536, $left)); echo $chunk; $left -= strlen($chunk); flush(); }
fclose($fh);
