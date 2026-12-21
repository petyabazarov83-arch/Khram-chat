import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';
import 'dart:io';
import 'dart:math' as math;
import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:file_picker/file_picker.dart';
import 'package:http_parser/http_parser.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:image/image.dart' as img;
import 'package:record/record.dart' as audio_record;
import 'package:flutter_background/flutter_background.dart';
import 'package:path_provider/path_provider.dart';
import 'package:camera/camera.dart' as camera;
import 'native_media.dart';
import 'package:http/http.dart' as http;
import 'package:livekit_client/livekit_client.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;
import 'feature_hub.dart';
import 'constellation_page.dart';

const apiBase = String.fromEnvironment('KHRAM_API_BASE_URL', defaultValue: 'https://khram-chat-production.up.railway.app');

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const KhramApp());
}

class Api {
  static const storage = FlutterSecureStorage();
  static String? token;
  static Uri uri(String path) => Uri.parse(apiBase + path);

  // Never feed an HTML proxy/error page to jsonDecode. Include enough response
  // metadata to identify a stale API URL, missing route, or upstream failure.
  static Map<String, dynamic> _decodeResponse(
    http.Response response, String method, String path,
  ) {
    final body = response.body;
    dynamic decoded;
    if (body.trim().isEmpty) {
      decoded = <String, dynamic>{};
    } else {
      try {
        decoded = jsonDecode(body);
      } catch (_) {
        final contentType = response.headers['content-type'] ?? 'не указан';
        final compact = body.replaceAll(RegExp(r'\s+'), ' ').trim();
        final preview = compact.length > 180 ? compact.substring(0, 180) : compact;
        final requestUrl = response.request?.url.toString() ?? uri(path).toString();
        throw FormatException(
          'Сервер вернул не JSON. Запрос: $method $requestUrl; '
          'HTTP ${response.statusCode}; Content-Type: $contentType; '
          'ответ: $preview',
        );
      }
    }
    if (decoded is! Map) {
      throw FormatException(
        'Сервер вернул неожиданный формат вместо JSON-объекта '
        '(HTTP ${response.statusCode}, $method ${uri(path)}).',
      );
    }
    final data = Map<String, dynamic>.from(decoded);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw Exception(data['error'] ?? 'Ошибка сервера: ${response.statusCode}');
    }
    return data;
  }
  static Future<Map<String, dynamic>> post(String path, Map<String, dynamic> body, {bool auth = false}) async {
    final headers = <String, String>{'Content-Type': 'application/json'};
    if (auth && token != null) headers['Authorization'] = 'Bearer ' + token!;
    final r = await http.post(uri(path), headers: headers, body: jsonEncode(body)).timeout(const Duration(seconds: 25));
    return _decodeResponse(r, 'POST', path);
  }
  static Future<Map<String, dynamic>> get(String path, {bool auth = false}) async {
    final headers = <String, String>{};
    if (auth && token != null) headers['Authorization'] = 'Bearer ' + token!;
    final r = await http.get(uri(path), headers: headers).timeout(const Duration(seconds: 20));
    return _decodeResponse(r, 'GET', path);
  }
  static Future<Map<String, dynamic>> uploadFile(String fileName, Uint8List bytes) async {
    final request = http.MultipartRequest('POST', uri('/upload'));
    if (token != null) request.headers['Authorization'] = 'Bearer ' + token!;
    request.files.add(http.MultipartFile.fromBytes('file', bytes, filename: fileName));
    final streamed = await request.send().timeout(const Duration(minutes: 15));
    final response = await http.Response.fromStream(streamed);
    return _decodeResponse(response, 'POST', '/upload');
  }
  static Future<Map<String, dynamic>> uploadSticker(String name, String fileName, String mime, Uint8List bytes) async {
    final request = http.MultipartRequest('POST', uri('/api/stickers'));
    if (token != null) request.headers['Authorization'] = 'Bearer ' + token!;
    request.fields['name'] = name;
    request.files.add(http.MultipartFile.fromBytes('image', bytes, filename: fileName, contentType: MediaType.parse(mime)));
    final streamed = await request.send().timeout(const Duration(minutes: 2));
    final response = await http.Response.fromStream(streamed);
    return _decodeResponse(response, 'POST', '/api/stickers');
  }
  static Future<Map<String, dynamic>> put(String path, Map<String, dynamic> body, {bool auth = false}) async {
    final headers = <String, String>{'Content-Type': 'application/json'};
    if (auth && token != null) headers['Authorization'] = 'Bearer ' + token!;
    final r = await http.put(uri(path), headers: headers, body: jsonEncode(body)).timeout(const Duration(seconds: 25));
    return _decodeResponse(r, 'PUT', path);
  }
  static Future<Map<String, dynamic>> patch(String path, Map<String, dynamic> body, {bool auth = false}) async {
    final headers = <String, String>{'Content-Type': 'application/json'};
    if (auth && token != null) headers['Authorization'] = 'Bearer ' + token!;
    final r = await http.patch(uri(path), headers: headers, body: jsonEncode(body)).timeout(const Duration(seconds: 25));
    return _decodeResponse(r, 'PATCH', path);
  }
  static Future<Map<String, dynamic>> delete(String path, {bool auth = false}) async {
    final headers = <String, String>{};
    if (auth && token != null) headers['Authorization'] = 'Bearer ' + token!;
    final r = await http.delete(uri(path), headers: headers).timeout(const Duration(seconds: 25));
    return _decodeResponse(r, 'DELETE', path);
  }
  static Future<void> save(String value) async { token = value; await storage.write(key: 'khram_session', value: value); }
  static Future<void> clear() async { token = null; await storage.delete(key: 'khram_session'); }
}

class KhramApp extends StatelessWidget {
  const KhramApp({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'ХРАМ',
    debugShowCheckedModeBanner: false,
    theme: ThemeData(
      brightness: Brightness.dark,
      colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xFFF59E0B), brightness: Brightness.dark),
      scaffoldBackgroundColor: const Color(0xFF0B0E14),
      useMaterial3: true,
      inputDecorationTheme: InputDecorationTheme(
        filled: true, fillColor: const Color(0xFF171D27),
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(14)),
      ),
    ),
    home: const Gate(),
  );
}

class Gate extends StatefulWidget {
  const Gate({super.key});
  @override
  State<Gate> createState() => _GateState();
}
class _GateState extends State<Gate> {
  bool loading = true;
  bool signed = false;
  @override
  void initState() {
    super.initState();
    restore();
  }
  Future<void> restore() async {
    try {
      Api.token = await Api.storage.read(key: 'khram_session');
      if (Api.token != null) { await Api.get('/api/auth/me', auth: true); signed = true; }
    } catch (_) { await Api.clear(); }
    if (mounted) setState(() => loading = false);
  }
  @override
  Widget build(BuildContext context) => loading
    ? const Scaffold(body: Center(child: CircularProgressIndicator()))
    : signed ? const Messenger() : AuthPage(onDone: () => setState(() => signed = true));
}

class AuthPage extends StatefulWidget {
  const AuthPage({super.key, required this.onDone});
  final VoidCallback onDone;
  @override
  State<AuthPage> createState() => _AuthPageState();
}
class _AuthPageState extends State<AuthPage> {
  final login = TextEditingController();
  final password = TextEditingController();
  final phone = TextEditingController();
  final ownerCode = TextEditingController();
  bool register = false, busy = false;
  String? error;
  @override
  void dispose() { login.dispose(); password.dispose(); phone.dispose(); ownerCode.dispose(); super.dispose(); }
  Future<void> submit() async {
    setState(() { busy = true; error = null; });
    try {
      final result = await Api.post(register ? '/api/auth/register' : '/api/auth/login', {
        'username': login.text.trim(), 'password': password.text,
        if (register && phone.text.trim().isNotEmpty) 'phone': phone.text.trim(),
        if (register && ownerCode.text.trim().isNotEmpty) 'ownerSetupCode': ownerCode.text.trim(),
      });
      await Api.save(result['token'].toString());
      if (register && result['recoveryCode'] != null && mounted) {
        await showDialog<void>(context: context, barrierDismissible: false, builder: (ctx) => AlertDialog(
          title: const Text('Сохрани резервный код'),
          content: SelectableText('Запиши этот код в надёжное место. Он понадобится для восстановления доступа.\n\n' + result['recoveryCode'].toString()),
          actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Я сохранил'))],
        ));
      }
      widget.onDone();
    } catch (e) {
      if (mounted) setState(() => error = e.toString().replaceFirst('Exception: ', ''));
    } finally { if (mounted) setState(() => busy = false); }
  }
  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(child: Center(child: ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 430),
      child: ListView(shrinkWrap: true, padding: const EdgeInsets.all(24), children: [
        const SizedBox(height: 32),
        const Icon(Icons.forum_rounded, size: 64, color: Color(0xFFF59E0B)),
        const SizedBox(height: 12),
        const Text('Х Р А М', textAlign: TextAlign.center, style: TextStyle(fontSize: 28, fontWeight: FontWeight.w800, letterSpacing: 4)),
        const SizedBox(height: 8),
        Text(register ? 'Создать аккаунт' : 'Войти в мессенджер', textAlign: TextAlign.center),
        const SizedBox(height: 28),
        TextField(controller: login, textInputAction: TextInputAction.next, decoration: const InputDecoration(labelText: 'Логин')),
        const SizedBox(height: 12),
        TextField(controller: password, obscureText: true, decoration: InputDecoration(labelText: 'Пароль', helperText: register ? 'От 10 до 128 символов' : null)),
        if (register) ...[
          const SizedBox(height: 12),
          TextField(controller: phone, keyboardType: TextInputType.phone, decoration: const InputDecoration(labelText: 'Телефон (необязательно)')),
          const SizedBox(height: 12),
          TextField(controller: ownerCode, decoration: const InputDecoration(labelText: 'Код создателя (необязательно)')),
        ],
        if (error != null) Padding(padding: const EdgeInsets.only(top: 12), child: Text(error!, style: const TextStyle(color: Colors.redAccent))),
        const SizedBox(height: 20),
        FilledButton(onPressed: busy ? null : submit, child: Padding(
          padding: const EdgeInsets.all(12),
          child: busy ? const SizedBox(height: 20, width: 20, child: CircularProgressIndicator(strokeWidth: 2)) : Text(register ? 'Зарегистрироваться' : 'Войти'),
        )),
        TextButton(onPressed: busy ? null : () => setState(() { register = !register; error = null; }),
          child: Text(register ? 'У меня уже есть аккаунт' : 'Создать новый аккаунт')),
        const SizedBox(height: 18),
        const Text('Подключение к серверу ХРАМа', textAlign: TextAlign.center, style: TextStyle(color: Colors.white54, fontSize: 12)),
      ]),
    ))),
  );
}

class SearchContactDialog extends StatefulWidget {
  const SearchContactDialog({super.key});

  @override
  State<SearchContactDialog> createState() => _SearchContactDialogState();
}

class _SearchContactDialogState extends State<SearchContactDialog> {
  final TextEditingController controller = TextEditingController();
  int mode = 0;

  @override
  void dispose() {
    controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Найти контакт'),
    content: Column(mainAxisSize: MainAxisSize.min, children: [
      SegmentedButton<int>(
        segments: const [
          ButtonSegment(value: 0, label: Text('UID'), icon: Icon(Icons.fingerprint)),
          ButtonSegment(value: 1, label: Text('Телефон'), icon: Icon(Icons.phone)),
        ],
        selected: {mode},
        onSelectionChanged: (value) {
          if (value.isEmpty || !mounted) return;
          setState(() => mode = value.first);
        },
      ),
      const SizedBox(height: 12),
      TextField(
        controller: controller,
        autofocus: true,
        keyboardType: mode == 1 ? TextInputType.phone : TextInputType.text,
        textInputAction: TextInputAction.search,
        onSubmitted: (_) => _submit(),
        decoration: InputDecoration(
          hintText: mode == 1 ? '+79990000000' : 'user-...',
          labelText: mode == 1 ? 'Номер в международном формате' : 'UID пользователя',
        ),
      ),
      if (mode == 1) const Padding(
        padding: EdgeInsets.only(top: 8),
        child: Text(
          'Найти по номеру можно только пользователей, которые разрешили такой поиск.',
          style: TextStyle(fontSize: 12, color: Colors.white60),
        ),
      ),
    ]),
    actions: [
      TextButton(onPressed: () => Navigator.of(context).pop(), child: const Text('Отмена')),
      FilledButton(onPressed: _submit, child: const Text('Найти')),
    ],
  );

  void _submit() {
    Navigator.of(context).pop({'mode': mode, 'value': controller.text.trim()});
  }
}

class Messenger extends StatefulWidget {
  const Messenger({super.key});
  @override
  State<Messenger> createState() => _MessengerState();
}
class _MessengerState extends State<Messenger> {
  io.Socket? socket;
  Map<String, dynamic> profile = {};
  List<Map<String, dynamic>> contacts = [], groups = [], messages = [];
  Set<String> onlineUids = <String>{};
  Map<String, int> unread = {};
  Map<String, dynamic>? active;
  final input = TextEditingController();
  bool loading = true;
  String? error, callId, caller;
  bool outgoing = false;
  int selectedTab = 0;
  audio_record.AudioRecorder? voiceRecorder;
  bool voiceRecording = false;
  Timer? voiceTimer;
  int voiceSeconds = 0;
  String voiceStyle = 'wave';
  bool soundsEnabled = true;
  final AudioPlayer messageSoundPlayer = AudioPlayer();

  bool get desktopPlatform => defaultTargetPlatform == TargetPlatform.windows ||
      defaultTargetPlatform == TargetPlatform.linux || defaultTargetPlatform == TargetPlatform.macOS;
  @override
  void initState() { super.initState(); connect(); }
  @override
  void dispose() { voiceTimer?.cancel(); voiceRecorder?.dispose(); messageSoundPlayer.dispose(); socket?.dispose(); input.dispose(); super.dispose(); }

  List<Map<String, dynamic>> maps(dynamic value) => value is List
    ? value.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList()
    : <Map<String, dynamic>>[];

  Future<void> playMessageSound({required bool sent}) async {
    if (!soundsEnabled) return;
    try {
      const sampleRate = 22050;
      const sampleCount = 2205;
      final data = ByteData(44 + sampleCount * 2);
      void ascii(int offset, String value) {
        for (var i = 0; i < value.length; i++) {
          data.setUint8(offset + i, value.codeUnitAt(i));
        }
      }
      ascii(0, 'RIFF');
      data.setUint32(4, 36 + sampleCount * 2, Endian.little);
      ascii(8, 'WAVE');
      ascii(12, 'fmt ');
      data.setUint32(16, 16, Endian.little);
      data.setUint16(20, 1, Endian.little);
      data.setUint16(22, 1, Endian.little);
      data.setUint32(24, sampleRate, Endian.little);
      data.setUint32(28, sampleRate * 2, Endian.little);
      data.setUint16(32, 2, Endian.little);
      data.setUint16(34, 16, Endian.little);
      ascii(36, 'data');
      data.setUint32(40, sampleCount * 2, Endian.little);
      final frequency = sent ? 660.0 : 880.0;
      for (var i = 0; i < sampleCount; i++) {
        final envelope = math.min(1.0, math.min(i / 180.0, (sampleCount - i) / 280.0));
        final sample = (math.sin(2 * math.pi * frequency * i / sampleRate) * envelope * 4200).round();
        data.setInt16(44 + i * 2, sample, Endian.little);
      }
      await messageSoundPlayer.play(BytesSource(data.buffer.asUint8List()), volume: 0.22);
    } catch (_) {
      // Sound is optional and must never interrupt messaging.
    }
  }

  // The API returns signed media paths such as /uploads/file.mp4?token=...
  // Resolve them against the production API origin before passing them to
  // Flutter's network image/audio/video widgets.
  String? resolveMediaUrl(dynamic value) {
    final raw = value?.toString().trim() ?? '';
    if (raw.isEmpty) return null;
    final parsed = Uri.tryParse(raw);
    if (parsed == null) return null;
    if (parsed.hasScheme) {
      return (parsed.scheme == 'http' || parsed.scheme == 'https') ? raw : null;
    }
    if (raw.startsWith('//')) return 'https:$raw';
    return Uri.parse(apiBase).resolveUri(parsed).toString();
  }


  void connect() async {
    try {
      profile = (await Api.get('/api/auth/me', auth: true))['user'] as Map<String, dynamic>;
      try {
        final prefs = await Api.get('/api/preferences', auth: true);
        final value = (prefs['preferences'] as Map?)?['voiceStyle']?.toString();
        if (value == 'wave' || value == 'bars' || value == 'dots') voiceStyle = value!;
        soundsEnabled = (prefs['preferences'] as Map?)?['soundsEnabled'] != false;
      } catch (_) {}
    } catch (e) { if (mounted) setState(() { loading = false; error = e.toString(); }); return; }
    final s = io.io(apiBase, <String, dynamic>{
      'transports': ['websocket'], 'autoConnect': false, 'auth': {'token': Api.token}, 'reconnection': true,
    });
    socket = s;
    s.onConnect((_) { s.emit('register'); if (mounted) setState(() { loading = false; error = null; }); });
    s.onConnectError((e) { if (mounted) setState(() { loading = false; error = 'Нет соединения: ' + e.toString(); }); });
    s.on('my-contacts', (d) { if (mounted) setState(() => contacts = maps(d)); });
    s.on('online-users-list', (d) {
      if (!mounted || d is! List) return;
      final next = d.map((uid) => uid.toString()).where((uid) => uid.isNotEmpty).toSet();
      setState(() => onlineUids = next);
    });
    s.on('my-groups', (d) { if (mounted) setState(() => groups = maps(d)); });
    s.on('group-created', (d) {
      if (mounted && d is Map) setState(() {
        final group = Map<String, dynamic>.from(d);
        if (!groups.any((g) => g['id'] == group['id'])) groups.add(group);
      });
    });
    s.on('group-updated', (d) {
      if (mounted && d is Map) setState(() {
        final group = Map<String, dynamic>.from(d);
        final index = groups.indexWhere((g) => g['id'] == group['id']);
        if (index >= 0) groups[index] = group;
        if (active != null && active!['id'] == group['id']) { active = {...active!, 'name': group['name'], 'avatar': group['avatar'], 'settings': group['settings']}; }
      });
    });
    s.on('unread-counts', (d) { if (mounted && d is Map) setState(() => unread = d.map((k,v) => MapEntry(k.toString(), (v as num).toInt()))); });
    s.on('chat-history', (d) {
      if (mounted && d is Map && active != null && (d['targetUid'] == active!['id'] || d['chatId'] == active!['id'])) {
        final history = maps(d['history']);
        setState(() => messages = history);
        if (active!['isGroup'] != true) {
          for (final message in history) {
            if (message['senderUid'] != profile['uid'] && message['id'] != null) {
              s.emit('message-read', {'msgId': message['id'], 'targetUid': message['senderUid']});
            }
          }
        }
      }
    });
    s.on('message-edited', (d) {
      if (mounted && d is Map && active != null && d['chatId'] == active!['id']) {
        setState(() {
          messages = messages.map((m) => m['id'] == d['msgId'] ? {...m, 'content': d['newContent'], 'edited': true} : m).toList();
        });
      }
    });
    s.on('message-deleted', (d) {
      if (mounted && d is Map) setState(() => messages.removeWhere((m) => m['id'] == d['msgId']));
    });
    s.on('message-reactions-updated', (d) {
      if (mounted && d is Map && active != null && d['chatId'] == active!['id']) {
        setState(() {
          messages = messages.map((m) => m['id'] == d['msgId'] ? {...m, 'reactions': d['reactions']} : m).toList();
        });
      }
    });
    s.on('message-status', (d) {
      if (mounted && d is Map) {
        setState(() {
          messages = messages.map((m) => m['id'] == d['msgId'] ? {...m, 'status': d['status']} : m).toList();
        });
      }
    });
    s.on('chat message', (d) {
      if (!mounted || d is! Map) return;
      final m = Map<String, dynamic>.from(d);
      final isIncoming = m['senderUid'] != profile['uid'];
      if (isIncoming) playMessageSound(sent: false);
      if (isIncoming && m['id'] != null && m['senderUid'] != null) {
        s.emit('message-delivered', {'msgId': m['id'], 'targetUid': m['senderUid']});
        if (active != null && active!['isGroup'] != true && active!['id'] == m['senderUid']) {
          s.emit('message-read', {'msgId': m['id'], 'targetUid': m['senderUid']});
        }
      }
      if (active != null && (m['targetUid'] == active!['id'] || m['senderUid'] == active!['id'])) {
        setState(() => messages.add(m));
      }
    });
    s.on('livekit-group-call-started', (d) {
      if (d is Map && mounted && d['fromUid'] != profile['uid']) {
        showIncomingGroupCall(Map<String, dynamic>.from(d));
      }
    });
    s.on('livekit-group-call-ended', (d) {
      if (mounted && d is Map) snack('Групповой звонок завершён');
    });
    s.on('livekit-incoming-call', (d) {
      if (d is Map && mounted) {
        callId = d['callId'].toString(); caller = d['fromName']?.toString() ?? 'Контакт'; outgoing = false;
        showIncoming(callId!);
      }
    });
    s.on('livekit-call-accepted', (d) { if (d is Map && d['callId'] == callId) joinCall(callId!); });
    s.on('livekit-call-timeout', (_) { if (mounted) { setState(() { callId = null; caller = null; }); snack('Нет ответа'); } });
    s.on('livekit-call-ended', (d) { if (mounted && d is Map && d['callId'] == callId) setState(() { callId = null; caller = null; }); });
    s.on('chat-error', (d) { if (d is Map) snack(d['error'].toString()); });
    s.connect();
  }

  void snack(String text) { if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text))); }
  void open(Map<String, dynamic> chat) {
    setState(() { active = chat; messages = []; });
    socket?.emit('get-chat-history', {'targetUid': chat['id'], 'isGroup': chat['isGroup'] == true});
  }
  Future<void> openMediaCatalog() async {
    if (active == null) return;
    final selected = await Navigator.push<Map<String, dynamic>>(context, MaterialPageRoute(
      builder: (_) => KhramMediaPicker(),
    ));
    if (selected == null || active == null) return;
    socket?.emit('chat message', {
      'id': 'native-' + DateTime.now().microsecondsSinceEpoch.toString(),
      'targetUid': active!['id'], 'isGroup': active!['isGroup'] == true,
      ...selected,
    });
  }

  Future<void> attachFile() async {
    if (active == null) return;
    try {
      final picked = await FilePicker.platform.pickFiles(withData: true);
      if (picked == null || picked.files.isEmpty) return;
      final file = picked.files.single;
      final bytes = file.bytes;
      if (bytes == null || bytes.isEmpty) { snack('Не удалось прочитать файл.'); return; }
      snack('Загружаем ${file.name}…');
      final uploaded = await Api.uploadFile(file.name, bytes);
      socket?.emit('chat message', {
        'id': 'native-' + DateTime.now().microsecondsSinceEpoch.toString(),
        'targetUid': active!['id'], 'isGroup': active!['isGroup'] == true,
        'type': (uploaded['fileType']?.toString() ?? '').startsWith('image/') ? 'image' : 'file',
        'content': uploaded['url']?.toString() ?? '',
        'storageKey': uploaded['storageKey']?.toString() ?? '',
        'fileName': uploaded['fileName']?.toString() ?? file.name,
        'fileType': uploaded['fileType']?.toString() ?? 'application/octet-stream',
        'fileSize': uploaded['fileSize'] ?? bytes.length,
      });
      snack('Файл отправлен');
    } catch (e) { snack(e.toString().replaceFirst('Exception: ', '')); }
  }

  Future<void> recordVoiceMessage() async {
    if (active == null) return;
    if (voiceRecording) {
      voiceTimer?.cancel();
      String? path;
      try { path = await voiceRecorder?.stop(); }
      catch (e) { snack('Не удалось завершить запись: ' + e.toString()); }
      if (mounted) setState(() => voiceRecording = false);
      if (path == null || path.isEmpty) return;
      final targetUid = active?['id']?.toString();
      final isGroup = active?['isGroup'] == true;
      if (targetUid == null) return;
      try {
        final bytes = await File(path).readAsBytes();
        if (bytes.isEmpty) throw Exception('Запись получилась пустой.');
        snack('Отправляем голосовое сообщение…');
        final voiceFileName = path.toLowerCase().endsWith('.wav') ? 'voice-message.wav' : 'voice-message.m4a';
        final uploaded = await Api.uploadFile(voiceFileName, bytes);
        socket?.emit('chat message', {
          'id': 'audio-' + DateTime.now().microsecondsSinceEpoch.toString(),
          'targetUid': targetUid, 'isGroup': isGroup,
          'type': 'audio',
          'content': uploaded['url']?.toString() ?? '',
          'storageKey': uploaded['storageKey']?.toString() ?? '',
          'fileName': uploaded['fileName']?.toString() ?? 'voice-message.m4a',
          'fileType': uploaded['fileType']?.toString() ?? 'audio/mp4',
          'fileSize': uploaded['fileSize'] ?? bytes.length,
        });
        snack('Голосовое сообщение отправлено');
      } catch (e) { snack(e.toString().replaceFirst('Exception: ', '')); }
      return;
    }
    try {
      voiceRecorder ??= audio_record.AudioRecorder();
      // The record plugin does not expose a permission check on Windows.
      // Attempt to start recording there and let Media Foundation / Windows
      // privacy settings report an actual access error if the microphone is blocked.
      if (!desktopPlatform && !await voiceRecorder!.hasPermission()) {
        snack('Разреши ХРАМу доступ к микрофону.');
        return;
      }
      final directory = await getTemporaryDirectory();
      // Windows Media Foundation is more reliable with an uncompressed WAV
      // recording path. Keep AAC/M4A on mobile so Android uploads stay compact.
      final windowsRecording = Platform.isWindows;
      final extension = windowsRecording ? 'wav' : 'm4a';
      final path = directory.path + '/khram-voice-' +
          DateTime.now().microsecondsSinceEpoch.toString() + '.$extension';
      await voiceRecorder!.start(
        audio_record.RecordConfig(
          encoder: windowsRecording
              ? audio_record.AudioEncoder.wav
              : audio_record.AudioEncoder.aacLc,
          bitRate: windowsRecording ? 128000 : 64000,
          sampleRate: windowsRecording ? 44100 : (desktopPlatform ? 44100 : 24000),
          numChannels: 1,
        ),
        path: path,
      );
      if (!mounted) return;
      setState(() { voiceRecording = true; voiceSeconds = 0; });
      voiceTimer?.cancel();
      voiceTimer = Timer.periodic(const Duration(seconds: 1), (_) {
        if (mounted) setState(() => voiceSeconds++);
      });
    } catch (e) {
      snack('Не удалось начать запись: ' + e.toString().replaceFirst('Exception: ', ''));
    }
  }

  Future<void> recordVideoNote() async {
    if (active == null) return;
    final targetUid = active!['id'].toString();
    final isGroup = active!['isGroup'] == true;
    try {
      final file = await Navigator.push<camera.XFile>(
        context,
        MaterialPageRoute(builder: (_) => const KhramVideoNotePage()),
      );
      if (file == null) return;
      final bytes = await file.readAsBytes();
      if (bytes.isEmpty) throw Exception('Запись получилась пустой.');
      snack('Отправляем видеокружок…');
      final uploaded = await Api.uploadFile('video-circle.mp4', bytes);
      socket?.emit('chat message', {
        'id': 'circle-' + DateTime.now().microsecondsSinceEpoch.toString(),
        'targetUid': targetUid, 'isGroup': isGroup,
        'type': 'circle',
        'content': uploaded['url']?.toString() ?? '',
        'storageKey': uploaded['storageKey']?.toString() ?? '',
        'fileName': uploaded['fileName']?.toString() ?? 'video-circle.mp4',
        'fileType': uploaded['fileType']?.toString() ?? 'video/mp4',
        'fileSize': uploaded['fileSize'] ?? bytes.length,
      });
      snack('Видеокружок отправлен');
    } catch (e) {
      snack('Не удалось отправить видеокружок: ' + e.toString().replaceFirst('Exception: ', ''));
    }
  }

  Future<void> scanQr() async {
    if (desktopPlatform) {
      snack('Сканирование QR камерой пока доступно на Android и iPhone.');
      return;
    }
    final uid = await Navigator.push<String>(
      context,
      MaterialPageRoute(builder: (_) => const KhramQrScannerPage()),
    );
    if (uid == null || uid.isEmpty) return;
    socket?.once('uid-search-result', (d) {
      if (!mounted || d is! Map || d['user'] == null) { snack('Пользователь не найден'); return; }
      final user = Map<String, dynamic>.from(d['user'] as Map);
      open({'id': user['uid'], 'name': user['name'], 'isGroup': false});
      setState(() => selectedTab = 0);
    });
    socket?.once('uid-search-error', (d) => snack(d is Map ? d['error'].toString() : 'Ошибка поиска'));
    socket?.emit('find-user-by-uid', {'uid': uid});
    snack('QR распознан. Ищем пользователя…');
  }

  void send() {
    final text = input.text.trim();
    if (text.isEmpty || active == null) return;
    socket?.emit('chat message', {
      'id': 'native-' + DateTime.now().microsecondsSinceEpoch.toString(),
      'targetUid': active!['id'], 'isGroup': active!['isGroup'] == true,
      'type': 'text', 'content': text,
    });
    input.clear();
    playMessageSound(sent: true);
  }
  void addAndOpenContact(Map<String, dynamic> user) {
    final uid = user['uid']?.toString() ?? '';
    if (uid.isEmpty) { snack('Сервер не вернул UID пользователя.'); return; }
    // Persist the contact on the server; the my-contacts event refreshes the list.
    socket?.emit('save-contacts', [uid]);
    open({'id': uid, 'name': user['name']?.toString() ?? 'Контакт', 'isGroup': false});
    if (mounted) setState(() => selectedTab = 0);
  }

  Future<void> findUid() async {
    if (!mounted) return;
    final query = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (_) => const SearchContactDialog(),
    );
    if (!mounted || query == null) return;
    final value = (query['value'] ?? '').toString().trim();
    if (value.isEmpty) return;

    if (query['mode'] == 0) {
      socket?.once('uid-search-result', (d) {
        if (!mounted || d is! Map || d['user'] == null) {
          snack('Пользователь не найден');
          return;
        }
        final user = Map<String, dynamic>.from(d['user'] as Map);
        addAndOpenContact(user);
      });
      socket?.once('uid-search-error', (d) {
        if (mounted) snack(d is Map ? d['error'].toString() : 'Ошибка поиска');
      });
      socket?.emit('find-user-by-uid', {'uid': value});
      return;
    }

    // Accept common input styles: +7 (999) 000-00-00, 8 999..., 999...
    // Keep only digits, then mirror the server's Russian national-number rules.
    var digits = value.replaceAll(RegExp(r'\D'), '');
    if (digits.length == 11 && digits.startsWith('8')) digits = '7' + digits.substring(1);
    if (digits.length == 10) digits = '7' + digits;
    if (digits.length < 8 || digits.length > 15 || digits.startsWith('0')) {
      snack('Проверь номер: нужен код страны и номер, например +79990000000');
      return;
    }
    final normalized = '+' + digits;
    socket?.once('contacts-synced', (d) {
      if (!mounted) return;
      final found = maps(d);
      if (found.isEmpty) {
        snack('Аккаунт не найден или поиск по номеру отключён');
        return;
      }
      final user = found.first;
      addAndOpenContact(user);
    });
    socket?.once('phone-search-error', (d) {
      if (mounted) snack(d is Map ? d['error'].toString() : 'Ошибка поиска');
    });
    socket?.emit('sync-contacts', [normalized]);
  }

  Future<List<String>?> chooseGroupContacts({String title = 'Выбрать участников'}) async {
    final available = contacts.where((contact) {
      final uid = contact['uid']?.toString() ?? '';
      return uid.isNotEmpty && uid != profile['uid']?.toString();
    }).toList();
    if (available.isEmpty) {
      snack('Сначала добавь людей в контакты через поиск по UID или номеру телефона.');
      return null;
    }
    final selected = <String>{};
    return showDialog<List<String>>(context: context, builder: (ctx) => StatefulBuilder(
      builder: (ctx, refresh) => AlertDialog(
        title: Text(title),
        content: SizedBox(width: 420, height: 360, child: ListView(children: [
          for (final contact in available)
            CheckboxListTile(
              value: selected.contains(contact['uid'].toString()),
              title: Text(contact['name']?.toString() ?? 'Контакт'),
              subtitle: Text(contact['uid'].toString(), maxLines: 1, overflow: TextOverflow.ellipsis),
              onChanged: (checked) => refresh(() {
                final uid = contact['uid'].toString();
                if (checked == true) { selected.add(uid); } else { selected.remove(uid); }
              }),
            ),
        ])),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Отмена')),
          FilledButton(onPressed: () => Navigator.pop(ctx, selected.toList()), child: Text('Выбрать (${selected.length})')),
        ],
      ),
    ));
  }

  Future<void> createGroup() async {
    final name = TextEditingController();
    final ok = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
      title: const Text('Создать группу'),
      content: TextField(controller: name, maxLength: 80, decoration: const InputDecoration(labelText: 'Название группы')),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Отмена')),
        FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Создать'))],
    ));
    if (ok == true && name.text.trim().isNotEmpty) {
      final ids = await chooseGroupContacts(title: 'Добавить друзей в группу');
      if (!mounted) { name.dispose(); return; }
      final completer = Completer<void>();
      socket?.once('group-created', (_) { if (!completer.isCompleted) completer.complete(); });
      socket?.once('chat-error', (d) { if (!completer.isCompleted) completer.completeError(Exception(d is Map ? d['error'] : 'Не удалось создать группу')); });
      socket?.emit('create-group', {'name': name.text.trim(), 'members': ids ?? <String>[]});
      try { await completer.future.timeout(const Duration(seconds: 12)); if (mounted) snack('Группа создана'); }
      catch (e) { if (mounted) snack(e.toString().replaceFirst('Exception: ', '')); }
    }
    name.dispose();
  }

  Future<void> manageGroup() async {
    if (active == null || active!['isGroup'] != true) return;
    final groupId = active!['id'].toString();
    final completer = Completer<Map<String, dynamic>>();
    socket?.once('group-details', (d) {
      if (!completer.isCompleted && d is Map) completer.complete(Map<String, dynamic>.from(d));
    });
    socket?.once('group-management-error', (d) {
      if (!completer.isCompleted) completer.completeError(Exception(d is Map ? d['error'] : 'Ошибка группы'));
    });
    socket?.emit('get-group-details', {'groupId': groupId});
    try {
      final details = await completer.future.timeout(const Duration(seconds: 10));
      if (!mounted) return;
      final nameController = TextEditingController(text: details['name']?.toString() ?? '');
      final myRole = details['myRole']?.toString() ?? 'member';
      final settings = Map<String, dynamic>.from(details['settings'] as Map? ?? const {});
      final isAdmin = myRole == 'owner' || myRole == 'admin';
      final canRename = isAdmin || settings['info'] == 'all';
      final canChangePhoto = isAdmin || settings['photo'] == 'all';
      final canAddMembers = isAdmin || settings['addMembers'] == 'all';
      var groupAvatar = details['avatar']?.toString() ?? '';
      var selectingGroupAvatar = false;
      Future<void> pickGroupAvatar(StateSetter refresh) async {
        try {
          refresh(() => selectingGroupAvatar = true);
          final picked = await FilePicker.platform.pickFiles(type: FileType.image, withData: true);
          if (picked == null || picked.files.isEmpty) return;
          final bytes = picked.files.single.bytes;
          if (bytes == null || bytes.isEmpty) { snack('Не удалось прочитать изображение.'); return; }
          final decoded = img.decodeImage(bytes);
          if (decoded == null) { snack('Выбери JPG, PNG или WebP.'); return; }
          var resized = img.copyResize(decoded, width: 512, height: 512, maintainAspect: true);
          var quality = 82;
          var encoded = img.encodeJpg(resized, quality: quality);
          while (encoded.length > 180000 && quality > 42) {
            quality -= 8;
            encoded = img.encodeJpg(resized, quality: quality);
          }
          if (encoded.length > 180000) {
            resized = img.copyResize(decoded, width: 384, height: 384, maintainAspect: true);
            encoded = img.encodeJpg(resized, quality: 48);
          }
          if (encoded.length > 180000) { snack('Фото слишком большое даже после сжатия.'); return; }
          refresh(() => groupAvatar = 'data:image/jpeg;base64,${base64Encode(encoded)}');
        } catch (e) {
          snack('Не удалось обработать фото: ${e.toString().replaceFirst('Exception: ', '')}');
        } finally {
          refresh(() => selectingGroupAvatar = false);
        }
      }
      String photoPermission = settings['photo'] == 'all' ? 'all' : 'admins';
      String infoPermission = settings['info'] == 'all' ? 'all' : 'admins';
      String addPermission = settings['addMembers'] == 'all' ? 'all' : 'admins';
      await showDialog<void>(context: context, builder: (ctx) => StatefulBuilder(
        builder: (ctx, refresh) => AlertDialog(
          title: const Text('Настройки группы'),
          content: SizedBox(width: 460, height: 440, child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              TextField(controller: nameController, maxLength: 80, enabled: canRename,
                decoration: const InputDecoration(labelText: 'Название группы')),
              const SizedBox(height: 8),
              Text('Твоя роль: $myRole', style: Theme.of(ctx).textTheme.bodySmall),
              if (canChangePhoto) ...[
                const SizedBox(height: 8),
                Row(children: [
                  CircleAvatar(radius: 24, backgroundImage: groupAvatar.startsWith('data:image/') ? MemoryImage(base64Decode(groupAvatar.substring(groupAvatar.indexOf(',') + 1))) : null,
                    child: groupAvatar.isEmpty ? const Icon(Icons.group) : null),
                  const SizedBox(width: 10),
                  OutlinedButton.icon(onPressed: selectingGroupAvatar ? null : () => pickGroupAvatar(refresh),
                    icon: const Icon(Icons.photo_camera_outlined), label: Text(selectingGroupAvatar ? 'Обработка…' : 'Изменить фото')),
                ]),
              ],
              if (myRole == 'owner') ...[
                const SizedBox(height: 10),
                const Text('Права участников'),
                DropdownButtonFormField<String>(
                  value: photoPermission,
                  decoration: const InputDecoration(labelText: 'Кто может менять фото'),
                  items: const [
                    DropdownMenuItem(value: 'admins', child: Text('Только администраторы')),
                    DropdownMenuItem(value: 'all', child: Text('Все участники')),
                  ],
                  onChanged: (v) => refresh(() => photoPermission = v ?? 'admins'),
                ),
                DropdownButtonFormField<String>(
                  value: infoPermission,
                  decoration: const InputDecoration(labelText: 'Кто может менять название'),
                  items: const [
                    DropdownMenuItem(value: 'admins', child: Text('Только администраторы')),
                    DropdownMenuItem(value: 'all', child: Text('Все участники')),
                  ],
                  onChanged: (v) => refresh(() => infoPermission = v ?? 'admins'),
                ),
                DropdownButtonFormField<String>(
                  value: addPermission,
                  decoration: const InputDecoration(labelText: 'Кто может добавлять участников'),
                  items: const [
                    DropdownMenuItem(value: 'admins', child: Text('Только администраторы')),
                    DropdownMenuItem(value: 'all', child: Text('Все участники')),
                  ],
                  onChanged: (v) => refresh(() => addPermission = v ?? 'admins'),
                ),
              ],
              const Divider(height: 20),
              const Text('Участники', style: TextStyle(fontWeight: FontWeight.bold)),
              Expanded(child: ListView(children: [
                for (final member in (details['members'] as List? ?? const []).whereType<Map>())
                  ListTile(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    title: Text(member['name']?.toString() ?? 'Участник'),
                    subtitle: Text('${member['uid']} · ${member['role']}'),
                    trailing: member['role'] != 'owner' &&
                      (myRole == 'owner' || (myRole == 'admin' && member['role'] == 'member'))
                      ? PopupMenuButton<String>(
                        tooltip: 'Действия с участником',
                        onSelected: (value) {
                          if (value == 'remove') {
                            socket?.emit('group-remove-member', {'groupId': groupId, 'memberUid': member['uid']});
                            Navigator.pop(ctx);
                            snack('Запрос на удаление участника отправлен');
                          } else {
                            socket?.emit('group-set-admin', {
                              'groupId': groupId, 'memberUid': member['uid'], 'isAdmin': value == 'admin'
                            });
                            Navigator.pop(ctx);
                          }
                        },
                        itemBuilder: (_) => [
                          if (myRole == 'owner')
                            PopupMenuItem(
                              value: member['role'] == 'admin' ? 'member' : 'admin',
                              child: Text(member['role'] == 'admin' ? 'Снять администратора' : 'Назначить администратором'),
                            ),
                          const PopupMenuItem(value: 'remove', child: Text('Удалить из группы')),
                        ],
                      ) : null,
                  ),
              ])),
            ],
          )),
          actions: [
            if (myRole == 'owner')
              TextButton(
                onPressed: () {
                  Navigator.pop(ctx);
                  showDialog<void>(context: context, builder: (confirmCtx) => AlertDialog(
                    title: const Text('Удалить группу?'),
                    content: const Text('Группа и её история будут удалены для всех участников.'),
                    actions: [
                      TextButton(onPressed: () => Navigator.pop(confirmCtx), child: const Text('Отмена')),
                      FilledButton(onPressed: () {
                        socket?.emit('delete-chat', {'chatId': groupId, 'isGroup': true});
                        setState(() { groups.removeWhere((g) => g['id'] == groupId); active = null; messages = []; });
                        Navigator.pop(confirmCtx);
                        snack('Запрос на удаление группы отправлен');
                      }, child: const Text('Удалить')),
                    ],
                  ));
                },
                child: const Text('Удалить группу', style: TextStyle(color: Colors.red)),
              ),
            TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Закрыть')),
            if (canRename || canChangePhoto || myRole == 'owner')
              FilledButton(onPressed: () {
                final newName = nameController.text.trim();
                if (newName.isEmpty) { snack('Название группы не может быть пустым'); return; }
                final payload = <String, dynamic>{'groupId': groupId};
                if (canRename && newName != details['name']) payload['name'] = newName;
                if (canChangePhoto && groupAvatar != (details['avatar']?.toString() ?? '')) payload['avatar'] = groupAvatar;
                if (myRole == 'owner') payload['settings'] = {
                  'photo': photoPermission, 'info': infoPermission, 'addMembers': addPermission,
                };
                if (payload.length > 1) socket?.emit('group-update', payload);
                Navigator.pop(ctx);
                if (payload.length > 1) snack('Сохраняем настройки группы…');
              }, child: const Text('Сохранить')),
            if (canAddMembers)
              OutlinedButton(onPressed: () { Navigator.pop(ctx); addGroupMembers(groupId); },
                child: const Text('Добавить')),
          ],
        ),
      ));
      nameController.dispose();
    } catch (e) {
      if (mounted) snack(e.toString().replaceFirst('Exception: ', ''));
    }
  }

  Future<void> addGroupMembers(String groupId) async {
    final ids = await chooseGroupContacts(title: 'Добавить участников в группу');
    if (ids == null || ids.isEmpty) return;
    final completer = Completer<void>();
    socket?.once('group-updated', (_) { if (!completer.isCompleted) completer.complete(); });
    socket?.once('group-management-error', (d) {
      if (!completer.isCompleted) completer.completeError(Exception(d is Map ? d['error'] : 'Не удалось добавить участников'));
    });
    socket?.emit('group-add-members', {'groupId': groupId, 'members': ids});
    try {
      await completer.future.timeout(const Duration(seconds: 12));
      if (mounted) snack('Участники добавлены в группу');
    } catch (e) {
      if (mounted) snack(e.toString().replaceFirst('Exception: ', ''));
    }
  }

  Future<void> startCall() async {
    if (active == null) return;
    var stage = 'подготовка запроса';
    if (active!['isGroup'] == true) {
      try {
        final groupId = active!['id'].toString();
        stage = 'создание группового звонка на сервере';
        final result = await Api.post('/api/livekit/group-calls', {'groupId': groupId}, auth: true);
        stage = 'подключение к групповой комнате';
        await joinGroupCall(groupId, result['callId'].toString(), initialData: result);
      } catch (e) {
        snack('Ошибка звонка (' + stage + '): ' + e.toString().replaceFirst('Exception: ', ''));
      }
      return;
    }
    try {
      stage = 'создание личного звонка на сервере';
      final result = await Api.post('/api/livekit/calls', {'targetUid': active!['id']}, auth: true);
      callId = result['callId'].toString(); caller = active!['name']?.toString() ?? 'Контакт'; outgoing = true;
      if (mounted) setState(() {});
      snack('Вызываем ' + caller!);
    } catch (e) {
      snack('Ошибка звонка (' + stage + '): ' + e.toString().replaceFirst('Exception: ', ''));
    }
  }
  Future<void> showIncomingGroupCall(Map<String, dynamic> data) async {
    final groupId = data['groupId']?.toString() ?? '';
    final callId = data['callId']?.toString() ?? '';
    if (groupId.isEmpty || callId.isEmpty || !mounted) return;
    final group = groups.cast<Map<String, dynamic>?>().firstWhere(
      (item) => item?['id']?.toString() == groupId, orElse: () => null,
    );
    final groupName = group?['name']?.toString() ?? 'Группа';
    final accepted = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => AlertDialog(
        title: const Text('Групповой звонок'),
        content: Text('${data['fromName'] ?? 'Участник'} приглашает в звонок «$groupName».'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Позже')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Присоединиться')),
        ],
      ),
    );
    if (accepted == true && mounted) await joinGroupCall(groupId, callId);
  }

  Future<void> joinGroupCall(String groupId, String callId, {Map<String, dynamic>? initialData}) async {
    var stage = initialData == null ? 'получение токена группового звонка' : 'подготовка группового звонка';
    Room? room;
    try {
      final data = initialData ?? await Api.post('/api/livekit/group-token', {
        'groupId': groupId, 'callId': callId,
      }, auth: true);
      final url = data['url']?.toString() ?? '';
      final token = data['token']?.toString() ?? '';
      if (url.isEmpty || token.isEmpty) throw Exception('Сервер не вернул адрес комнаты или токен.');
      stage = 'подключение к групповой комнате LiveKit';
      final connectedRoom = Room();
      room = connectedRoom;
      await connectedRoom.connect(url, token);
      var microphoneReady = false;
      try {
        stage = 'включение микрофона';
        await connectedRoom.localParticipant?.setMicrophoneEnabled(true);
        microphoneReady = true;
      } catch (_) {
        // Keep the participant in the room if audio capture is unavailable.
      }
      if (!Platform.isAndroid) {
        try { await connectedRoom.localParticipant?.setCameraEnabled(true); } catch (_) {}
      }
      if (!mounted) {
        await room.disconnect();
        socket?.emit('livekit-group-call-leave', {'groupId': groupId});
        return;
      }
      final group = groups.cast<Map<String, dynamic>?>().firstWhere(
        (item) => item?['id']?.toString() == groupId, orElse: () => null,
      );
      await Navigator.push(context, MaterialPageRoute(
        builder: (_) => CallPage(room: connectedRoom, title: group?['name']?.toString() ?? 'Групповой звонок', initialMic: microphoneReady),
      ));
      await connectedRoom.disconnect();
      socket?.emit('livekit-group-call-leave', {'groupId': groupId});
    } catch (e) {
      try { await room?.disconnect(); } catch (_) {}
      socket?.emit('livekit-group-call-leave', {'groupId': groupId});
      if (mounted) snack('Ошибка группового звонка (' + stage + '): ' + e.toString().replaceFirst('Exception: ', ''));
    }
  }

  Future<void> showIncoming(String id) async {
    final accepted = await showDialog<bool>(context: context, barrierDismissible: false, builder: (ctx) => AlertDialog(
      title: const Text('Входящий звонок'), content: Text('Звонит: ' + (caller ?? 'Контакт')),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Отклонить')),
        FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Ответить')),
      ],
    ));
    if (accepted == true) socket?.emit('livekit-call-accept', {'callId': id});
    else { socket?.emit('livekit-call-decline', {'callId': id}); if (mounted) setState(() { callId = null; caller = null; }); }
  }
  Future<void> joinCall(String id) async {
    Room? room;
    var stage = 'получение токена звонка';
    try {
      final data = await Api.post('/api/livekit/token', {'callId': id}, auth: true);
      final url = data['url']?.toString() ?? '';
      final token = data['token']?.toString() ?? '';
      if (url.isEmpty || token.isEmpty) {
        throw Exception('Сервер не вернул адрес комнаты или токен.');
      }
      stage = 'подключение к комнате LiveKit';
      room = Room();
      await room.connect(url, token);
      var microphoneReady = false;
      try {
        stage = 'включение микрофона';
        await room.localParticipant?.setMicrophoneEnabled(true);
        microphoneReady = true;
      } catch (_) {}
      if (!Platform.isAndroid) {
        try { await room.localParticipant?.setCameraEnabled(true); } catch (_) {}
      }
      if (!mounted) { await room.disconnect(); return; }
      stage = 'открытие окна звонка';
      await Navigator.push(context, MaterialPageRoute(builder: (_) => CallPage(room: room!, title: caller ?? 'Звонок', initialMic: microphoneReady)));
      await room.disconnect();
      socket?.emit('livekit-call-end', {'callId': id});
      if (mounted) setState(() { callId = null; caller = null; });
    } catch (e) {
      try { await room?.disconnect(); } catch (_) {}
      snack('Ошибка звонка (' + stage + '): ' + e.toString().replaceFirst('Exception: ', ''));
    }
  }
  Future<void> logout() async {
    await Api.clear();
    if (!mounted) return;
    Navigator.of(context).pushAndRemoveUntil(MaterialPageRoute(builder: (_) => AuthPage(onDone: () {
      Navigator.of(context).pushReplacement(MaterialPageRoute(builder: (_) => const Messenger()));
    })), (_) => false);
  }

  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, constraints) {
    final wide = constraints.maxWidth >= 900;
    return Scaffold(
      appBar: AppBar(
        title: Text(selectedTab == 0 ? 'ХРАМ' : selectedTab == 1 ? 'Профиль' : 'Настройки',
          style: const TextStyle(fontWeight: FontWeight.w800, letterSpacing: 2)),
        actions: [
          if (selectedTab == 0) IconButton(onPressed: findUid, icon: const Icon(Icons.person_search), tooltip: 'Найти контакт'),
          if (selectedTab == 0) IconButton(onPressed: createGroup, icon: const Icon(Icons.group_add), tooltip: 'Создать группу'),
          if (selectedTab == 0) IconButton(onPressed: () {
            Navigator.push(context, MaterialPageRoute(builder: (_) => KhramConstellationPage(
              contacts: contacts, groups: groups, onOpenChat: (chat) {
                Navigator.pop(context);
                open(chat);
              },
            )));
          }, icon: const Icon(Icons.auto_awesome), tooltip: 'Созвездие ХРАМА'),
          if (wide) IconButton(onPressed: logout, icon: const Icon(Icons.logout), tooltip: 'Выйти'),
        ],
      ),
      body: loading ? const Center(child: CircularProgressIndicator())
        : error != null ? Center(child: Padding(padding: const EdgeInsets.all(24), child: Column(
            mainAxisSize: MainAxisSize.min, children: [
              Text(error!, textAlign: TextAlign.center), const SizedBox(height: 12),
              FilledButton(onPressed: () => setState(() { loading = true; error = null; connect(); }), child: const Text('Повторить')),
            ])))
        : wide ? desktopBody() : mobileBody(),
      bottomNavigationBar: wide || loading || error != null ? null : NavigationBar(
        selectedIndex: selectedTab,
        onDestinationSelected: (index) => setState(() { selectedTab = index; active = null; }),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.chat_bubble_outline), selectedIcon: Icon(Icons.chat), label: 'Чаты'),
          NavigationDestination(icon: Icon(Icons.person_outline), selectedIcon: Icon(Icons.person), label: 'Профиль'),
          NavigationDestination(icon: Icon(Icons.settings_outlined), selectedIcon: Icon(Icons.settings), label: 'Настройки'),
        ],
      ),
    );
  });

  Widget desktopBody() => Row(children: [
    NavigationRail(
      selectedIndex: selectedTab,
      onDestinationSelected: (index) => setState(() { selectedTab = index; active = null; }),
      labelType: NavigationRailLabelType.all,
      destinations: const [
        NavigationRailDestination(icon: Icon(Icons.chat_bubble_outline), selectedIcon: Icon(Icons.chat), label: Text('Чаты')),
        NavigationRailDestination(icon: Icon(Icons.person_outline), selectedIcon: Icon(Icons.person), label: Text('Профиль')),
        NavigationRailDestination(icon: Icon(Icons.settings_outlined), selectedIcon: Icon(Icons.settings), label: Text('Настройки')),
      ],
    ),
    const VerticalDivider(width: 1),
    Expanded(child: selectedTab == 1 ? profilePage() : selectedTab == 2 ? settingsPage() : Row(children: [
      SizedBox(width: 320, child: chatList()),
      const VerticalDivider(width: 1),
      Expanded(child: active == null ? emptyChatPlaceholder() : chatPage()),
    ])),
  ]);

  Widget mobileBody() {
    if (selectedTab == 1) return profilePage();
    if (selectedTab == 2) return settingsPage();
    return active == null ? chatList() : chatPage();
  }

  Widget emptyChatPlaceholder() => Center(child: Column(
    mainAxisSize: MainAxisSize.min, children: const [
      Icon(Icons.forum_outlined, size: 64, color: Colors.white24),
      SizedBox(height: 14),
      Text('ХРАМ', style: TextStyle(fontSize: 22, fontWeight: FontWeight.bold)),
      SizedBox(height: 6),
      Text('Выбери чат слева или найди друга по UID', style: TextStyle(color: Colors.white54)),
    ],
  ));

  Future<void> reportActiveContact() async {
    if (active == null || active!['isGroup'] == true) return;
    const categories = <String, String>{
      'spam': 'Спам', 'harassment': 'Оскорбления и травля',
      'impersonation': 'Выдаёт себя за другого',
      'inappropriate': 'Неприемлемый контент', 'fraud': 'Мошенничество', 'other': 'Другое',
    };
    var category = 'spam';
    final details = TextEditingController();
    final result = await showDialog<bool>(context: context, builder: (ctx) =>
      StatefulBuilder(builder: (ctx, refresh) => AlertDialog(
        title: const Text('Пожаловаться на пользователя'),
        content: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, children: [
          DropdownButtonFormField<String>(
            value: category, decoration: const InputDecoration(labelText: 'Причина жалобы'),
            items: categories.entries.map((e) => DropdownMenuItem(value: e.key, child: Text(e.value))).toList(),
            onChanged: (v) => refresh(() => category = v ?? 'spam'),
          ),
          const SizedBox(height: 10),
          TextField(controller: details, maxLines: 4, maxLength: 2000,
            decoration: const InputDecoration(labelText: 'Подробности (необязательно)')),
        ])),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Отмена')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Отправить жалобу')),
        ],
      )));
    if (result != true || active == null) { details.dispose(); return; }
    try {
      await Api.post('/api/moderation/report', {
        'targetUid': active!['id'].toString(), 'category': category, 'details': details.text.trim(),
      }, auth: true);
      if (mounted) snack('Жалоба отправлена создателю ХРАМа');
    } catch (e) {
      if (mounted) snack(e.toString().replaceFirst('Exception: ', ''));
    } finally { details.dispose(); }
  }

  Future<void> openModerationPanel() async {
    try {
      final access = await Api.get('/api/moderation/access', auth: true);
      if (access['canViewReports'] != true) {
        if (mounted) snack('Панель доступна только создателю и назначенным помощникам.');
        return;
      }
      var reports = <Map<String, dynamic>>[];
      var helpers = <Map<String, dynamic>>[];
      var bans = <Map<String, dynamic>>[];
      var loadingPanel = true;
      var initialLoadStarted = false;
      String? panelError;
      String? banWarning;
      final helperUid = TextEditingController();
      Future<void> reload(StateSetter refresh) async {
        refresh(() { loadingPanel = true; panelError = null; banWarning = null; });
        try {
          final result = await Api.get('/api/owner/reports', auth: true);
          reports = (result['reports'] as List? ?? const []).whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e)).toList();
          if (access['canManageHelpers'] == true) {
            final helperResult = await Api.get('/api/owner/helpers', auth: true);
            helpers = (helperResult['helpers'] as List? ?? const []).whereType<Map>()
              .map((e) => Map<String, dynamic>.from(e)).toList();
            // Ban management is an optional newer server feature. Older production
            // deployments may not have this route yet; don't let that hide reports.
            try {
              final banResult = await Api.get('/api/owner/bans', auth: true);
              bans = (banResult['bans'] as List? ?? const []).whereType<Map>()
                .map((e) => Map<String, dynamic>.from(e)).toList();
            } catch (e) {
              bans = [];
              // The production server may not yet expose ban management.
              // Keep reports/helpers visible and show a non-blocking notice.
              banWarning = 'Управление блокировками пока недоступно на сервере.';
            }
          }
        } catch (e) { panelError = e.toString().replaceFirst('Exception: ', ''); }
        refresh(() => loadingPanel = false);
      }
      await showDialog<void>(context: context, builder: (ctx) => StatefulBuilder(
        builder: (ctx, refresh) {
          if (!initialLoadStarted) {
            initialLoadStarted = true;
            Future.microtask(() => reload(refresh));
          }
          return AlertDialog(
            title: Text(access['role'] == 'owner' ? '🛡 Панель создателя' : '🛡 Панель модерации'),
            content: SizedBox(width: 520, height: 480, child: loadingPanel
              ? const Center(child: CircularProgressIndicator())
              : panelError != null ? Center(child: Text(panelError!))
              : Column(children: [
                  if (banWarning != null)
                    Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(banWarning!, style: const TextStyle(color: Colors.orangeAccent))),
                  Row(children: [
                    Expanded(child: Text('Жалобы: ${reports.length}', style: const TextStyle(fontWeight: FontWeight.bold))),
                    IconButton(onPressed: () => reload(refresh), icon: const Icon(Icons.refresh), tooltip: 'Обновить'),
                  ]),
                  Expanded(child: reports.isEmpty
                    ? const Center(child: Text('Новых жалоб пока нет'))
                    : ListView(children: [
                        for (final report in reports)
                          Card(child: Padding(padding: const EdgeInsets.all(10), child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start, children: [
                              Text('${report['target_name'] ?? 'Пользователь'} · ${report['category'] ?? ''}',
                                style: const TextStyle(fontWeight: FontWeight.bold)),
                              Text('От: ${report['reporter_name'] ?? report['reporter_uid'] ?? 'пользователь'}',
                                style: const TextStyle(fontSize: 12, color: Colors.white60)),
                              if ((report['details'] ?? '').toString().isNotEmpty)
                                Padding(padding: const EdgeInsets.only(top: 6), child: Text(report['details'].toString())),
                              const SizedBox(height: 8),
                              Wrap(spacing: 6, children: [
                                for (final status in const {'reviewing':'В работу','resolved':'Решена','dismissed':'Отклонить'}.entries)
                                  OutlinedButton(onPressed: () async {
                                    try {
                                      await Api.patch('/api/owner/reports/${report['id']}', {'status': status.key}, auth: true);
                                      await reload(refresh);
                                    } catch (e) { refresh(() => panelError = e.toString()); }
                                  }, child: Text(status.value)),
                                if (access['canManageHelpers'] == true)
                                  PopupMenuButton<int?>(
                                    tooltip: 'Блокировка пользователя',
                                    onSelected: (hours) async {
                                      try {
                                        await Api.post('/api/owner/users/${Uri.encodeComponent(report['target_uid'].toString())}/ban',
                                          {'durationHours': hours, 'reason': 'Решение создателя по жалобе #${report['id']}'}, auth: true);
                                        await reload(refresh);
                                        snack(hours == null ? 'Аккаунт заблокирован навсегда' : 'Аккаунт заблокирован на ${hours} ч.');
                                      } catch (e) { refresh(() => panelError = e.toString()); }
                                    },
                                    itemBuilder: (_) => const [
                                      PopupMenuItem<int?>(value: 1, child: Text('Заблокировать на 1 час')),
                                      PopupMenuItem<int?>(value: 24, child: Text('Заблокировать на 24 часа')),
                                      PopupMenuItem<int?>(value: 72, child: Text('Заблокировать на 3 дня')),
                                      PopupMenuItem<int?>(value: 168, child: Text('Заблокировать на 7 дней')),
                                      PopupMenuItem<int?>(value: 720, child: Text('Заблокировать на 30 дней')),
                                      PopupMenuItem<int?>(value: null, child: Text('Заблокировать навсегда')),
                                    ],
                                    child: const Padding(padding: EdgeInsets.all(8), child: Icon(Icons.gavel_outlined)),
                                  ),
                              ]),
                            ],
                          ))),
                      ])),
                  if (access['canManageHelpers'] == true) ...[
                    const Divider(),
                    const Align(alignment: Alignment.centerLeft, child: Text('Блокировки аккаунтов', style: TextStyle(fontWeight: FontWeight.bold))),
                    SizedBox(height: 110, child: bans.isEmpty
                      ? const Center(child: Text('Активных блокировок нет'))
                      : ListView(children: [
                          for (final ban in bans)
                            ListTile(dense: true,
                              title: Text(ban['username']?.toString() ?? ban['user_uid'].toString()),
                              subtitle: Text(ban['expires_at'] == null ? 'Навсегда' : 'До ${ban['expires_at']}'),
                              trailing: IconButton(icon: const Icon(Icons.lock_open), tooltip: 'Снять блокировку', onPressed: () async {
                                try {
                                  await Api.delete('/api/owner/users/${Uri.encodeComponent(ban['user_uid'].toString())}/ban', auth: true);
                                  await reload(refresh);
                                } catch (e) { refresh(() => panelError = e.toString()); }
                              }),
                            ),
                        ])),
                    const Divider(),
                    const Align(alignment: Alignment.centerLeft, child: Text('Помощники создателя', style: TextStyle(fontWeight: FontWeight.bold))),
                    Row(children: [
                      Expanded(child: TextField(controller: helperUid, decoration: const InputDecoration(hintText: 'UID помощника'))),
                      IconButton(icon: const Icon(Icons.person_add), tooltip: 'Назначить помощником', onPressed: () async {
                        try {
                          await Api.post('/api/owner/helpers', {'uid': helperUid.text.trim()}, auth: true);
                          helperUid.clear(); await reload(refresh);
                        } catch (e) { refresh(() => panelError = e.toString()); }
                      }),
                    ]),
                    SizedBox(height: 90, child: ListView(children: [
                      for (final helper in helpers)
                        ListTile(dense: true, title: Text(helper['username']?.toString() ?? helper['user_uid'].toString()),
                          subtitle: Text(helper['user_uid'].toString()),
                          trailing: IconButton(icon: const Icon(Icons.person_remove), tooltip: 'Снять помощника', onPressed: () async {
                            try {
                              await Api.delete('/api/owner/helpers/${Uri.encodeComponent(helper['user_uid'].toString())}', auth: true);
                              await reload(refresh);
                            } catch (e) { refresh(() => panelError = e.toString()); }
                          })),
                    ])),
                  ],
                ])),
            actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Закрыть'))],
          );
        },
      ));
      helperUid.dispose();
    } catch (e) {
      if (mounted) snack(e.toString().replaceFirst('Exception: ', ''));
    }
  }

  Future<void> blockActiveContact() async {
    if (active == null || active!['isGroup'] == true) return;
    try {
      await Api.post('/api/moderation/block', {'targetUid': active!['id']}, auth: true);
      if (mounted) snack('Пользователь добавлен в блокировку');
    } catch (e) { snack(e.toString().replaceFirst('Exception: ', '')); }
  }

  Future<void> manageBlocks() async {
    try {
      final result = await Api.get('/api/moderation/blocks', auth: true);
      final blocked = (result['blockedUids'] as List? ?? const []).map((e) => e.toString()).toList();
      if (!mounted) return;
      await showDialog<void>(context: context, builder: (ctx) => AlertDialog(
        title: const Text('Заблокированные пользователи'),
        content: SizedBox(width: 420, height: 320, child: blocked.isEmpty
          ? const Center(child: Text('Список пуст'))
          : ListView(children: [
              for (final uid in blocked)
                ListTile(title: Text(uid, maxLines: 1, overflow: TextOverflow.ellipsis),
                  trailing: IconButton(icon: const Icon(Icons.lock_open), tooltip: 'Разблокировать',
                    onPressed: () async {
                      try {
                        await Api.delete('/api/moderation/block/${Uri.encodeComponent(uid)}', auth: true);
                        blocked.remove(uid);
                        if (mounted) setState(() {});
                        if (ctx.mounted) Navigator.pop(ctx);
                        manageBlocks();
                      } catch (e) { if (ctx.mounted) ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text(e.toString()))); }
                    }),
                ),
            ])),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Закрыть'))],
      ));
    } catch (e) { if (mounted) snack(e.toString().replaceFirst('Exception: ', '')); }
  }

  Future<void> showMyQr() async {
    final uid = profile['uid']?.toString() ?? '';
    if (uid.isEmpty) return snack('UID ещё не загружен');
    await showDialog<void>(context: context, builder: (ctx) => AlertDialog(
      title: const Text('Мой QR-код ХРАМа'),
      content: Column(mainAxisSize: MainAxisSize.min, children: [
        QrImageView(data: uid, version: QrVersions.auto, size: 220, backgroundColor: Colors.white),
        const SizedBox(height: 10),
        SelectableText(uid, textAlign: TextAlign.center),
      ]),
      actions: [TextButton(onPressed: () { Clipboard.setData(ClipboardData(text: uid)); Navigator.pop(ctx); snack('UID скопирован'); }, child: const Text('Копировать UID')),
        FilledButton(onPressed: () => Navigator.pop(ctx), child: const Text('Закрыть'))],
    ));
  }

  Future<void> editProfile() async {
    final name = TextEditingController(text: (profile['username'] ?? profile['name'] ?? '').toString());
    final phone = TextEditingController(text: (profile['phone'] ?? '').toString());
    var phoneSearchEnabled = profile['phoneSearchEnabled'] == true;
    var avatar = profile['avatar']?.toString() ?? '';
    var selectingAvatar = false;

    Future<void> pickAvatar(StateSetter refresh) async {
      try {
        refresh(() => selectingAvatar = true);
        final picked = await FilePicker.platform.pickFiles(type: FileType.image, withData: true);
        if (picked == null || picked.files.isEmpty) return;
        final bytes = picked.files.single.bytes;
        if (bytes == null || bytes.isEmpty) { snack('Не удалось прочитать изображение.'); return; }
        final decoded = img.decodeImage(bytes);
        if (decoded == null) { snack('Этот формат изображения не поддерживается. Выбери JPG, PNG или WebP.'); return; }
        var resized = img.copyResize(decoded, width: 512, height: 512, maintainAspect: true);
        var quality = 82;
        var encoded = img.encodeJpg(resized, quality: quality);
        while (encoded.length > 180000 && quality > 42) {
          quality -= 8;
          encoded = img.encodeJpg(resized, quality: quality);
        }
        if (encoded.length > 180000) {
          resized = img.copyResize(decoded, width: 384, height: 384, maintainAspect: true);
          encoded = img.encodeJpg(resized, quality: 48);
        }
        if (encoded.length > 180000) {
          snack('Изображение слишком большое даже после сжатия.');
          return;
        }
        refresh(() => avatar = 'data:image/jpeg;base64,${base64Encode(encoded)}');
      } catch (e) {
        snack('Не удалось обработать фото: ${e.toString().replaceFirst('Exception: ', '')}');
      } finally {
        refresh(() => selectingAvatar = false);
      }
    }

    final result = await showDialog<Map<String, dynamic>>(context: context, builder: (ctx) => StatefulBuilder(
      builder: (ctx, refresh) => AlertDialog(
        title: const Text('Изменить профиль'),
        content: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, children: [
          CircleAvatar(
            radius: 38,
            backgroundImage: avatar.startsWith('data:image/') ? MemoryImage(base64Decode(avatar.substring(avatar.indexOf(',') + 1))) : null,
            child: avatar.isEmpty ? const Icon(Icons.person, size: 38) : null,
          ),
          const SizedBox(height: 8),
          OutlinedButton.icon(
            onPressed: selectingAvatar ? null : () => pickAvatar(refresh),
            icon: const Icon(Icons.photo_library_outlined),
            label: Text(selectingAvatar ? 'Обработка…' : 'Выбрать фото'),
          ),
          TextField(controller: name, maxLength: 40, decoration: const InputDecoration(labelText: 'Имя')),
          TextField(controller: phone, keyboardType: TextInputType.phone, decoration: const InputDecoration(labelText: 'Телефон (+код страны)')),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            value: phoneSearchEnabled,
            onChanged: (value) => refresh(() => phoneSearchEnabled = value),
            title: const Text('Разрешить поиск по номеру'),
            subtitle: const Text('Другие смогут найти тебя, если знают номер.'),
          ),
        ])),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Отмена')),
          FilledButton(onPressed: () => Navigator.pop(ctx, {'save': true}), child: const Text('Сохранить')),
        ],
      ),
    ));
    if (result?['save'] == true) {
      if (phoneSearchEnabled && phone.text.trim().isEmpty) {
        snack('Чтобы разрешить поиск по номеру, сначала укажи телефон.');
        name.dispose(); phone.dispose();
        return;
      }
      try {
        final saved = await Api.patch('/api/auth/profile', {
          'username': name.text.trim(),
          'phone': phone.text.trim(),
          'avatar': avatar,
          'phoneSearchEnabled': phoneSearchEnabled,
        }, auth: true);
        if (mounted) setState(() => profile = Map<String, dynamic>.from(saved['user'] as Map));
        if (mounted) snack('Профиль сохранён');
      } catch (e) { snack(e.toString().replaceFirst('Exception: ', '')); }
    }
    name.dispose(); phone.dispose();
  }

  Widget profilePage() => ListView(padding: const EdgeInsets.all(24), children: [
    Center(child: Column(children: [
      CircleAvatar(
        radius: 42,
        backgroundImage: (profile['avatar']?.toString().startsWith('data:image/') == true)
          ? MemoryImage(base64Decode(profile['avatar'].toString().substring(profile['avatar'].toString().indexOf(',') + 1)))
          : null,
        child: (profile['avatar']?.toString().startsWith('data:image/') == true) ? null : Text(
          (profile['name'] ?? profile['username'] ?? 'Х').toString().characters.first.toUpperCase(),
          style: const TextStyle(fontSize: 30, fontWeight: FontWeight.bold)),
      ),
      const SizedBox(height: 12),
      Text(profile['name']?.toString() ?? profile['username']?.toString() ?? 'Пользователь',
        style: const TextStyle(fontSize: 22, fontWeight: FontWeight.bold)),
      const SizedBox(height: 6),
      const Text('Профиль ХРАМа', style: TextStyle(color: Colors.white54)),
    ])),
    const SizedBox(height: 24),
    Card(child: ListTile(
      leading: const Icon(Icons.fingerprint, color: Colors.amber),
      title: const Text('Твой UID'),
      subtitle: SelectableText(profile['uid']?.toString() ?? 'Не получен'),
      trailing: IconButton(icon: const Icon(Icons.copy), tooltip: 'Копировать UID',
        onPressed: () {
          final uid = profile['uid']?.toString() ?? '';
          if (uid.isNotEmpty) {
            Clipboard.setData(ClipboardData(text: uid));
            snack('UID скопирован');
          }
        }),
    )),
    Card(child: ListTile(
      leading: const Icon(Icons.phone_outlined),
      title: const Text('Телефон'),
      subtitle: Text(profile['phone']?.toString().isNotEmpty == true ? profile['phone'].toString() : 'Не указан'),
    )),
    const SizedBox(height: 12),
    FilledButton.icon(onPressed: showMyQr, icon: const Icon(Icons.qr_code_2), label: const Text('Показать мой QR-код')),
    const SizedBox(height: 8),
    OutlinedButton.icon(onPressed: scanQr, icon: const Icon(Icons.qr_code_scanner), label: const Text('Сканировать QR-код друга')),
    const SizedBox(height: 8),
    FilledButton.icon(onPressed: editProfile, icon: const Icon(Icons.edit), label: const Text('Изменить профиль')),
    const SizedBox(height: 8),
    OutlinedButton.icon(onPressed: () {
      Navigator.push(context, MaterialPageRoute(builder: (_) => const KhramPersonalRoomPage()));
    }, icon: const Icon(Icons.auto_awesome), label: const Text('Моя личная комната')),
    const SizedBox(height: 8),
    FilledButton.tonalIcon(onPressed: logout, icon: const Icon(Icons.logout), label: const Text('Выйти из аккаунта')),
  ]);

  Future<void> saveVoiceStyle(String value) async {
    setState(() => voiceStyle = value);
    try {
      await Api.put('/api/preferences', {'voiceStyle': value, 'soundsEnabled': soundsEnabled}, auth: true);
      snack('Внешний вид голосовых сообщений сохранён');
    } catch (e) {
      snack('Не удалось сохранить настройку: ${e.toString().replaceFirst('Exception: ', '')}');
    }
  }

  Future<void> saveSoundsEnabled(bool value) async {
    setState(() => soundsEnabled = value);
    try {
      await Api.put('/api/preferences', {'voiceStyle': voiceStyle, 'soundsEnabled': value}, auth: true);
      snack(value ? 'Звуки сообщений включены' : 'Звуки сообщений выключены');
    } catch (e) {
      setState(() => soundsEnabled = !value);
      snack('Не удалось сохранить настройку звуков: ${e.toString().replaceFirst('Exception: ', '')}');
    }
  }

  Widget settingsPage() => ListView(padding: const EdgeInsets.all(24), children: [
    const Text('Настройки приложения', style: TextStyle(fontSize: 22, fontWeight: FontWeight.bold)),
    const SizedBox(height: 16),
    Card(child: SwitchListTile(
      secondary: const Icon(Icons.volume_up_outlined, color: Colors.amber),
      title: const Text('Звуки сообщений'),
      subtitle: const Text('Короткий звук при отправке и получении сообщения'),
      value: soundsEnabled,
      onChanged: saveSoundsEnabled,
    )),
    Card(child: Padding(
      padding: const EdgeInsets.all(16),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const Row(children: [
          Icon(Icons.graphic_eq, color: Colors.amber),
          SizedBox(width: 10),
          Text('Голосовые отпечатки', style: TextStyle(fontWeight: FontWeight.w600)),
        ]),
        const SizedBox(height: 8),
        const Text('Выбери оформление индикатора голосовых сообщений. На звук и качество записи это не влияет.',
          style: TextStyle(color: Colors.white60, fontSize: 12)),
        const SizedBox(height: 8),
        DropdownButtonFormField<String>(
          value: voiceStyle,
          decoration: const InputDecoration(labelText: 'Стиль волны'),
          items: const [
            DropdownMenuItem(value: 'wave', child: Text('Мягкая волна')),
            DropdownMenuItem(value: 'bars', child: Text('Столбики')),
            DropdownMenuItem(value: 'dots', child: Text('Точки')),
          ],
          onChanged: (value) { if (value != null) saveVoiceStyle(value); },
        ),
      ]),
    )),
    Card(child: ListTile(
      leading: const Icon(Icons.devices, color: Colors.amber),
      title: const Text('Тип устройства'),
      subtitle: Text(desktopPlatform ? 'Компьютер — интерфейс для большого экрана' : 'Телефон / планшет — мобильный интерфейс'),
    )),
    const Card(child: ListTile(
      leading: Icon(Icons.cloud_done_outlined),
      title: Text('Сервер ХРАМА'),
      subtitle: Text('Подключение к существующему аккаунту и чатам'),
    )),
    const Card(child: ListTile(
      leading: Icon(Icons.info_outline),
      title: Text('ХРАМ — Native Beta'),
      subtitle: Text('Ранняя Flutter-версия. Некоторые функции ещё переносятся.'),
    )),
    Card(child: ListTile(
      leading: const Icon(Icons.shield_outlined, color: Colors.amber),
      title: const Text('Панель создателя / модерации'),
      subtitle: const Text('Жалобы и помощники создателя'),
      trailing: const Icon(Icons.chevron_right),
      onTap: openModerationPanel,
    )),
    Card(child: ListTile(
      leading: const Icon(Icons.block),
      title: const Text('Заблокированные пользователи'),
      subtitle: const Text('Просмотр и разблокировка'),
      trailing: const Icon(Icons.chevron_right),
      onTap: manageBlocks,
    )),
    const SizedBox(height: 12),
    OutlinedButton.icon(onPressed: logout, icon: const Icon(Icons.logout), label: const Text('Выйти из аккаунта')),
  ]);

  Widget chatList() {
    final all = <Map<String, dynamic>>[
      {'id': 'bot-assistant', 'name': 'ИИ Помощник 🤖', 'isGroup': false},
      ...contacts.where((c) => c['uid'] != 'bot-assistant').map((c) => {'id': c['uid'], 'name': c['name'], 'isGroup': false}),
      ...groups.map((g) => {'id': g['id'], 'name': g['name'], 'isGroup': true}),
    ];
    return Column(children: [
      if (callId != null) ListTile(
        leading: const Icon(Icons.call, color: Colors.amber),
        title: Text((outgoing ? 'Вызов: ' : 'Звонок: ') + (caller ?? 'Контакт')),
        trailing: IconButton(icon: const Icon(Icons.call_end, color: Colors.red),
          onPressed: () { socket?.emit('livekit-call-end', {'callId': callId}); setState(() { callId = null; caller = null; }); }),
      ),
      Expanded(child: all.isEmpty
        ? const Center(child: Text('Чатов пока нет. Найди друга по UID.'))
        : ListView.separated(
            itemCount: all.length, separatorBuilder: (_, __) => const Divider(height: 1, indent: 72),
            itemBuilder: (ctx, i) {
              final c = all[i]; final id = c['id'].toString();
              final isGroup = c['isGroup'] == true;
              final isOnline = !isGroup && onlineUids.contains(id);
              return ListTile(
                leading: Stack(clipBehavior: Clip.none, children: [
                  CircleAvatar(child: Icon(isGroup ? Icons.groups : Icons.person)),
                  if (!isGroup) Positioned(right: -1, bottom: -1, child: Container(
                    width: 12, height: 12,
                    decoration: BoxDecoration(
                      color: isOnline ? Colors.greenAccent : Colors.grey,
                      shape: BoxShape.circle,
                      border: Border.all(color: const Color(0xFF0B0E14), width: 2),
                    ),
                  )),
                ]),
                title: Text(c['name']?.toString() ?? 'Контакт'),
                subtitle: Text(isGroup ? 'Группа' : (isOnline ? 'В сети · $id' : 'Не в сети · $id'), maxLines: 1, overflow: TextOverflow.ellipsis),
                trailing: (unread[id] ?? 0) > 0 ? CircleAvatar(radius: 12, child: Text(unread[id].toString(), style: const TextStyle(fontSize: 11))) : null,
                onTap: () => open(c),
              );
            },
          )),
    ]);
  }
  Future<void> translateMessage(Map<String, dynamic> message) async {
    final original = (message['content'] ?? '').toString().trim();
    if (original.isEmpty) { snack('В сообщении нет текста для перевода.'); return; }
    if (original.length > 500) { snack('Для перевода сообщение должно быть не длиннее 500 символов.'); return; }

    const languages = <String, String>{
      'ru': 'Русский', 'en': 'English', 'nl': 'Nederlands',
      'de': 'Deutsch', 'fr': 'Français', 'es': 'Español',
      'uk': 'Українська', 'tr': 'Türkçe', 'it': 'Italiano', 'pl': 'Polski',
    };
    String source = 'autodetect';
    String target = 'en';
    bool consent = false;
    final options = await showDialog<Map<String, String>>(context: context, builder: (dialogContext) =>
      StatefulBuilder(builder: (dialogContext, refresh) => AlertDialog(
        title: const Text('Перевести сообщение'),
        content: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('Текст будет отправлен внешнему сервису MyMemory. Не отправляй туда пароли, личные данные или конфиденциальные сообщения.'),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            value: source,
            decoration: const InputDecoration(labelText: 'Язык исходного текста'),
            items: [const DropdownMenuItem(value: 'autodetect', child: Text('Определить автоматически')),
              ...languages.entries.map((entry) => DropdownMenuItem(value: entry.key, child: Text(entry.value)))],
            onChanged: (value) => refresh(() => source = value ?? 'autodetect'),
          ),
          const SizedBox(height: 8),
          DropdownButtonFormField<String>(
            value: target,
            decoration: const InputDecoration(labelText: 'Перевести на'),
            items: languages.entries.map((entry) => DropdownMenuItem(value: entry.key, child: Text(entry.value))).toList(),
            onChanged: (value) => refresh(() => target = value ?? 'en'),
          ),
          const SizedBox(height: 8),
          CheckboxListTile(
            contentPadding: EdgeInsets.zero, value: consent,
            title: const Text('Я согласен отправить текст внешнему сервису', style: TextStyle(fontSize: 13)),
            controlAffinity: ListTileControlAffinity.leading,
            onChanged: (value) => refresh(() => consent = value == true),
          ),
        ])),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Отмена')),
          FilledButton(onPressed: consent && (source == 'autodetect' || source != target)
            ? () => Navigator.pop(dialogContext, {'source': source, 'target': target})
            : null, child: const Text('Перевести')),
        ],
      )));
    if (options == null) return;
    if (options['source'] != 'autodetect' && options['source'] == options['target']) {
      snack('Выбери другой язык перевода.'); return;
    }
    try {
      snack('Переводим сообщение…');
      final uri = Uri.https('api.mymemory.translated.net', '/get', {
        'q': original, 'langpair': '${options['source']}|${options['target']}',
      });
      final response = await http.get(uri, headers: {'Accept': 'application/json'}).timeout(const Duration(seconds: 25));
      if (response.statusCode < 200 || response.statusCode >= 300) throw Exception('Сервис перевода временно недоступен.');
      final data = jsonDecode(response.body) as Map<String, dynamic>;
      final responseData = data['responseData'];
      final translated = responseData is Map ? responseData['translatedText']?.toString() : null;
      if (translated == null || translated.isEmpty || data['responseStatus'].toString() != '200') {
        throw Exception(data['responseDetails']?.toString() ?? 'Не удалось перевести это сообщение.');
      }
      if (!mounted) return;
      await showDialog<void>(context: context, builder: (ctx) => AlertDialog(
        title: const Text('Перевод'),
        content: SelectableText(translated),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Закрыть'))],
      ));
    } catch (e) {
      if (mounted) snack('Ошибка перевода: ${e.toString().replaceFirst('Exception: ', '')}');
    }
  }

  Future<void> messageActions(Map<String, dynamic> message) async {
    final mine = message['senderUid'] == profile['uid'];
    final choice = await showModalBottomSheet<String>(context: context, builder: (ctx) => SafeArea(child: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        if ((message['type'] == null || message['type'] == 'text') && (message['content']?.toString().trim().isNotEmpty ?? false))
          ListTile(leading: const Icon(Icons.translate), title: const Text('Перевести сообщение'), onTap: () => Navigator.pop(ctx, 'translate')),
        for (final emoji in ['👍','❤️','😂','😮','😢','🔥'])
          ListTile(leading: Text(emoji, style: const TextStyle(fontSize: 24)), title: Text('Поставить реакцию $emoji'),
            onTap: () => Navigator.pop(ctx, 'react:$emoji')),
        if (mine) ListTile(leading: const Icon(Icons.edit), title: const Text('Изменить сообщение'), onTap: () => Navigator.pop(ctx, 'edit')),
        if (mine) ListTile(leading: const Icon(Icons.delete_outline, color: Colors.redAccent), title: const Text('Удалить сообщение'), onTap: () => Navigator.pop(ctx, 'delete')),
        if (!mine && active?['isGroup'] != true) ListTile(leading: const Icon(Icons.block), title: const Text('Заблокировать пользователя'), onTap: () => Navigator.pop(ctx, 'block')),
      ],
    )));
    if (choice == null || active == null) return;
    final targetUid = active!['id'].toString();
    final isGroup = active!['isGroup'] == true;
    if (choice == 'translate') {
      await translateMessage(message);
    } else if (choice.startsWith('react:')) {
      socket?.emit('toggle-message-reaction', {'msgId': message['id'], 'targetUid': targetUid, 'isGroup': isGroup, 'emoji': choice.substring(6)});
    } else if (choice == 'edit') {
      final editor = TextEditingController(text: message['content']?.toString() ?? '');
      final ok = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
        title: const Text('Изменить сообщение'),
        content: TextField(controller: editor, maxLines: 5, maxLength: 100000),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Отмена')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Сохранить'))],
      ));
      if (ok == true && editor.text.trim().isNotEmpty) {
        socket?.emit('edit-message', {'msgId': message['id'], 'targetUid': targetUid, 'isGroup': isGroup, 'newContent': editor.text.trim()});
        setState(() {
          messages = messages.map((m) => m['id'] == message['id'] ? {...m, 'content': editor.text.trim(), 'edited': true} : m).toList();
        });
      }
      editor.dispose();
    } else if (choice == 'delete') {
      socket?.emit('delete-message', {'msgId': message['id'], 'targetUid': targetUid, 'isGroup': isGroup});
      setState(() => messages.removeWhere((m) => m['id'] == message['id']));
    } else if (choice == 'block') {
      await blockActiveContact();
    }
  }

  Widget chatPage() => Column(children: [
    Material(color: const Color(0xFF151A22), child: Row(children: [
      IconButton(onPressed: () => setState(() => active = null), icon: const Icon(Icons.arrow_back)),
      Expanded(child: Text(active?['name']?.toString() ?? 'Чат', style: const TextStyle(fontWeight: FontWeight.bold))),
      if (active?['isGroup'] != true && active?['id'] != 'bot-assistant')
        PopupMenuButton<String>(
          tooltip: 'Безопасность', icon: const Icon(Icons.shield_outlined),
          onSelected: (value) async {
            if (value == 'block') await blockActiveContact();
            if (value == 'report') await reportActiveContact();
          },
          itemBuilder: (_) => const [
            PopupMenuItem(value: 'block', child: ListTile(dense: true, leading: Icon(Icons.block), title: Text('Заблокировать'))),
            PopupMenuItem(value: 'report', child: ListTile(dense: true, leading: Icon(Icons.flag_outlined), title: Text('Пожаловаться'))),
          ],
        ),
      if (active?['isGroup'] == true) IconButton(onPressed: manageGroup, icon: const Icon(Icons.group), tooltip: 'Участники группы'),
      IconButton(onPressed: startCall, icon: const Icon(Icons.call, color: Colors.amber), tooltip: active?['isGroup'] == true ? 'Групповой звонок' : 'Позвонить'),
      IconButton(
        tooltip: 'Функции чата',
        icon: const Icon(Icons.widgets_outlined),
        onPressed: () {
          final chat = active!;
          Navigator.push(context, MaterialPageRoute(builder: (_) => KhramFeatureHub(
            targetUid: chat['id'].toString(),
            isGroup: chat['isGroup'] == true,
            chatName: chat['name']?.toString() ?? 'Функции чата',
          )));
        },
      ),
    ])),
    Expanded(child: messages.isEmpty ? const Center(child: Text('Начни общение 👋')) : ListView.builder(
      padding: const EdgeInsets.all(12), itemCount: messages.length,
      itemBuilder: (ctx, i) {
        final m = messages[i]; final mine = m['senderUid'] == profile['uid'];
        final mediaUrl = resolveMediaUrl(m['content']);
        final reactions = (m['reactions'] as List? ?? const []).whereType<Map>().toList();
        return Align(alignment: mine ? Alignment.centerRight : Alignment.centerLeft, child: GestureDetector(
          // На телефонах меню открывается долгим нажатием, на ПК — правой кнопкой мыши.
          onLongPress: () => messageActions(m),
          onSecondaryTapUp: (_) => messageActions(m),
          child: Container(
            constraints: const BoxConstraints(maxWidth: 320), margin: const EdgeInsets.symmetric(vertical: 4),
            padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 9),
            decoration: BoxDecoration(color: mine ? const Color(0xFF4A3516) : const Color(0xFF1B2635), borderRadius: BorderRadius.circular(14)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              if (m['type'] == 'image' && mediaUrl != null)
                ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.network(mediaUrl!, width: 240, height: 190, fit: BoxFit.cover,
                  errorBuilder: (_, __, ___) => const Text('Не удалось загрузить изображение'))),
              if ((m['type'] == 'gif' || m['isSticker'] == true) && mediaUrl != null)
                ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.network(mediaUrl!, width: 220, height: 190, fit: BoxFit.contain,
                  errorBuilder: (_, __, ___) => const Text('Не удалось загрузить анимацию'))),
              if (m['type'] == 'file' && m['isSticker'] != true) Row(mainAxisSize: MainAxisSize.min, children: [
                const Icon(Icons.insert_drive_file_outlined, size: 20),
                const SizedBox(width: 8),
                Flexible(child: Text(m['fileName']?.toString() ?? 'Файл', maxLines: 2, overflow: TextOverflow.ellipsis)),
              ]),
              if (m['type'] == 'audio' && mediaUrl != null)
                KhramVoicePlayer(url: mediaUrl!, style: voiceStyle),
              if (m['type'] == 'circle' && mediaUrl != null)
                KhramVideoNotePlayer(url: mediaUrl!),
              if (m['type'] == 'call_event') Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(m['callStatus'] == 'missed' ? Icons.call_missed : Icons.call, size: 19,
                  color: m['callStatus'] == 'missed' ? Colors.redAccent : Colors.greenAccent),
                const SizedBox(width: 7),
                Flexible(child: Text(m['content']?.toString() ?? 'Звонок')),
              ]),
              if (m['type'] != 'image' && m['type'] != 'file' && m['type'] != 'gif' && m['type'] != 'audio' && m['type'] != 'circle' && m['type'] != 'call_event' && m['isSticker'] != true) Text(m['content']?.toString() ?? ''),
              if (m['edited'] == true) const Text('изменено', style: TextStyle(fontSize: 10, color: Colors.white54)),
              if (reactions.isNotEmpty) Wrap(spacing: 4, children: [
                for (final reaction in reactions)
                  Chip(visualDensity: VisualDensity.compact, label: Text('${reaction['emoji']} ${(reaction['users'] as List? ?? const []).length}', style: const TextStyle(fontSize: 11))),
              ]),
              if (mine && m['status'] != null) Align(alignment: Alignment.centerRight, child: Text(
                m['status'] == 'read' ? 'Прочитано' : m['status'] == 'delivered' ? 'Доставлено' : '',
                style: const TextStyle(fontSize: 10, color: Colors.white54))),
            ]),
          ),
        ));
      },
    )),
    SafeArea(top: false, child: Padding(padding: const EdgeInsets.fromLTRB(6, 6, 6, 10), child: Column(mainAxisSize: MainAxisSize.min, children: [
      if (voiceRecording) Padding(
        padding: const EdgeInsets.only(bottom: 6),
        child: Text('● Идёт запись: 00:' + voiceSeconds.toString().padLeft(2, '0') + ' — нажми микрофон ещё раз, чтобы отправить',
          style: const TextStyle(color: Colors.redAccent, fontSize: 12)),
      ),
      Row(children: [
        IconButton(onPressed: openMediaCatalog, tooltip: 'GIF и стикеры', icon: const Icon(Icons.gif_box_outlined)),
        IconButton(onPressed: attachFile, tooltip: 'Прикрепить файл', icon: const Icon(Icons.attach_file)),
        IconButton(onPressed: recordVoiceMessage, tooltip: voiceRecording ? 'Остановить и отправить голосовое' : 'Записать голосовое',
          color: voiceRecording ? Colors.redAccent : null, icon: Icon(voiceRecording ? Icons.stop_circle : Icons.mic)),
        IconButton(onPressed: recordVideoNote, tooltip: 'Записать видеокружок', icon: const Icon(Icons.video_camera_front_outlined)),
        Expanded(child: TextField(controller: input, minLines: 1, maxLines: 5, onSubmitted: (_) => send(),
          decoration: const InputDecoration(hintText: 'Сообщение…', contentPadding: EdgeInsets.symmetric(horizontal: 14, vertical: 12)))),
        const SizedBox(width: 4), IconButton.filled(onPressed: send, icon: const Icon(Icons.send)),
      ]),
    ]))),
  ]);
}

class CallPage extends StatefulWidget {
  const CallPage({super.key, required this.room, required this.title, this.initialMic = false});
  final Room room;
  final String title;
  final bool initialMic;
  @override
  State<CallPage> createState() => _CallPageState();
}
class _CallPageState extends State<CallPage> {
  late bool mic;
  bool camera = !Platform.isAndroid, screenSharing = false;

  @override
  void initState() {
    super.initState();
    mic = widget.initialMic;
    widget.room.addListener(_roomChanged);
    for (final participant in widget.room.remoteParticipants.values) {
      participant.addListener(_roomChanged);
    }
    widget.room.localParticipant?.addListener(_roomChanged);
  }

  void _roomChanged() { if (mounted) setState(() {}); }

  @override
  void dispose() {
    widget.room.removeListener(_roomChanged);
    for (final participant in widget.room.remoteParticipants.values) {
      participant.removeListener(_roomChanged);
    }
    widget.room.localParticipant?.removeListener(_roomChanged);
    if (Platform.isAndroid && FlutterBackground.isBackgroundExecutionEnabled) {
      unawaited(FlutterBackground.disableBackgroundExecution());
    }
    super.dispose();
  }

  Future<void> _toggleScreenShare() async {
    final local = widget.room.localParticipant;
    if (local == null) return;
    try {
      if (screenSharing) {
        await local.setScreenShareEnabled(false);
        if (Platform.isAndroid && FlutterBackground.isBackgroundExecutionEnabled) {
          await FlutterBackground.disableBackgroundExecution();
        }
        if (mounted) setState(() => screenSharing = false);
        return;
      }

      if (Platform.isAndroid) {
        final permission = await Hardware.instance.requestCapturePermission();
        if (!permission) return;
        final initialized = await FlutterBackground.initialize(
          androidConfig: const FlutterBackgroundAndroidConfig(
            notificationTitle: 'ХРАМ — демонстрация экрана',
            notificationText: 'Экран показывается участникам звонка',
            notificationImportance: AndroidNotificationImportance.normal,
          ),
        );
        if (!initialized) throw Exception('Не удалось подготовить фоновую службу демонстрации.');
        final enabled = await FlutterBackground.enableBackgroundExecution();
        if (!enabled) throw Exception('Android не разрешил запустить демонстрацию экрана.');
        await local.setScreenShareEnabled(true);
      } else if (Platform.isWindows || Platform.isMacOS || Platform.isLinux) {
        final sourceId = await ScreenSelectDialog.show(
          context,
          titleText: 'Что показывать участникам?',
          screenTabText: 'Весь экран',
          windowTabText: 'Окно',
          cancelText: 'Отмена',
          shareText: 'Начать показ',
        );
        if (sourceId == null) return;
        final track = await LocalVideoTrack.createScreenShareTrack(
          ScreenShareCaptureOptions(sourceId: sourceId, maxFrameRate: 12.0),
        );
        await local.publishVideoTrack(track);
      } else {
        throw Exception('Демонстрация экрана на этой платформе пока не настроена.');
      }

      if (mounted) setState(() => screenSharing = true);
    } catch (e) {
      if (Platform.isAndroid && FlutterBackground.isBackgroundExecutionEnabled) {
        await FlutterBackground.disableBackgroundExecution();
      }
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Не удалось включить демонстрацию: ${e.toString().replaceFirst('Exception: ', '')}')),
        );
      }
    }
  }

  Widget _participantTile(String name, VideoTrack? track) => ClipRRect(
    borderRadius: BorderRadius.circular(14),
    child: Container(
      color: const Color(0xFF171D27),
      child: Stack(fit: StackFit.expand, children: [
        if (track != null) VideoTrackRenderer(track, fit: VideoViewFit.cover)
        else const Center(child: Icon(Icons.person, size: 54, color: Colors.white38)),
        Positioned(left: 10, bottom: 10, child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          decoration: BoxDecoration(color: Colors.black54, borderRadius: BorderRadius.circular(8)),
          child: Text(name, style: const TextStyle(color: Colors.white)),
        )),
      ]),
    ),
  );

  List<Widget> _videoTiles() {
    final tiles = <Widget>[];
    final local = widget.room.localParticipant;
    if (local != null) {
      for (final publication in local.videoTrackPublications) {
        final track = publication.track;
        if (track is VideoTrack) {
          final isScreen = publication.source == TrackSource.screenShareVideo;
          tiles.add(_participantTile(isScreen ? 'Ваш экран' : 'Вы', track));
        }
      }
      if (local.videoTrackPublications.isEmpty) {
        tiles.add(_participantTile('Вы', null));
      }
    }
    for (final participant in widget.room.remoteParticipants.values) {
      final name = participant.name.isNotEmpty ? participant.name : 'Участник';
      for (final publication in participant.videoTrackPublications) {
        final track = publication.track;
        if (track is VideoTrack) {
          final isScreen = publication.source == TrackSource.screenShareVideo;
          tiles.add(_participantTile(isScreen ? 'Экран · $name' : name, track));
        }
      }
      if (participant.videoTrackPublications.isEmpty) {
        tiles.add(_participantTile(name, null));
      }
    }
    return tiles;
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(widget.title)),
    body: Column(children: [
      Expanded(child: LayoutBuilder(builder: (context, constraints) {
        final tiles = _videoTiles();
        if (tiles.isEmpty) return const Center(child: Text('Подключаем видео…'));
        final columns = constraints.maxWidth > 700 ? 2 : 1;
        return GridView.count(
          padding: const EdgeInsets.all(10),
          crossAxisCount: columns,
          mainAxisSpacing: 10,
          crossAxisSpacing: 10,
          childAspectRatio: columns == 1 ? 1.15 : 1.45,
          children: tiles,
        );
      })),
      Padding(padding: const EdgeInsets.fromLTRB(12, 16, 12, 24), child: Wrap(
        alignment: WrapAlignment.center,
        spacing: 12,
        runSpacing: 10,
        children: [
          IconButton.filled(onPressed: () async {
            final next = !mic;
            try {
              await widget.room.localParticipant?.setMicrophoneEnabled(next);
              if (mounted) setState(() => mic = next);
            } catch (e) {
              if (mounted) ScaffoldMessenger.of(context).showSnackBar(
                SnackBar(content: Text('Микрофон не запустился: ${e.toString().replaceFirst('Exception: ', '')}')),
              );
            }
          }, icon: Icon(mic ? Icons.mic : Icons.mic_off), tooltip: mic ? 'Выключить микрофон' : 'Включить микрофон'),
          IconButton.filled(onPressed: () async { camera = !camera; await widget.room.localParticipant?.setCameraEnabled(camera); if (mounted) setState(() {}); }, icon: Icon(camera ? Icons.videocam : Icons.videocam_off), tooltip: camera ? 'Выключить камеру' : 'Включить камеру (на Android запускается вручную)'),
          IconButton.filledTonal(
            onPressed: _toggleScreenShare,
            icon: Icon(screenSharing ? Icons.stop_screen_share : Icons.screen_share),
            tooltip: screenSharing ? 'Остановить демонстрацию' : 'Показать экран',
          ),
          IconButton.filled(style: IconButton.styleFrom(backgroundColor: Colors.red), onPressed: () => Navigator.pop(context), icon: const Icon(Icons.call_end), tooltip: 'Завершить звонок'),
        ],
      )),
    ]),
  );
}
