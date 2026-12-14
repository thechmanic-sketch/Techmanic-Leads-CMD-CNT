<?php
/* Shared by upload.php and get.php.
   Recordings live OUTSIDE the public website folder, so nobody can open them by URL.
   Only someone signed in to the CRM / dialer (a valid Supabase login) can upload or play them. */

const SB_URL = 'https://ppzwjisjjgjyltfbclee.supabase.co';
const SB_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBwendqaXNqamdqeWx0ZmJjbGVlIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA3MjI3NjIsImV4cCI6MjA5NjI5ODc2Mn0.92Pp-i1-LksMKrE8U4LIONi6zcuTyAerprdTvP1q3j4';

/* /home/<account>/techmanic-recordings  (public_html/<site>/rec -> up three levels) */
function rec_store_dir() {
    return dirname(__DIR__, 3) . '/techmanic-recordings';
}

function rec_json($code, $data) {
    http_response_code($code);
    header('Content-Type: application/json');
    header('Cache-Control: no-store');
    echo json_encode($data);
    exit;
}

function rec_bearer() {
    $h = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
    if (!$h && function_exists('getallheaders')) {
        foreach (getallheaders() as $k => $v) if (strtolower($k) === 'authorization') $h = $v;
    }
    return preg_match('/^Bearer\s+([A-Za-z0-9._-]+)$/', trim($h), $m) ? $m[1] : '';
}

/* Asks Supabase who this login belongs to. Returns the user's email, or stops with 401. */
function rec_user() {
    $token = rec_bearer();
    if (!$token) rec_json(401, ['error' => 'Not signed in']);
    $headers = ['apikey: ' . SB_ANON, 'Authorization: Bearer ' . $token];
    $body = false; $code = 0;
    if (function_exists('curl_init')) {
        $c = curl_init(SB_URL . '/auth/v1/user');
        curl_setopt_array($c, [CURLOPT_RETURNTRANSFER => true, CURLOPT_HTTPHEADER => $headers, CURLOPT_TIMEOUT => 15]);
        $body = curl_exec($c);
        $code = curl_getinfo($c, CURLINFO_HTTP_CODE);
        curl_close($c);
    } else {
        $ctx = stream_context_create(['http' => ['header' => implode("\r\n", $headers), 'timeout' => 15, 'ignore_errors' => true]]);
        $body = @file_get_contents(SB_URL . '/auth/v1/user', false, $ctx);
        if (isset($http_response_header[0]) && preg_match('/\s(\d{3})\s/', $http_response_header[0], $m)) $code = (int)$m[1];
    }
    $u = $body ? json_decode($body, true) : null;
    if ($code !== 200 || empty($u['id'])) rec_json(401, ['error' => 'Sign-in expired, open the app again']);
    return $u['email'] ?? $u['id'];
}
