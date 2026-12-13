import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:file_picker/file_picker.dart';
import 'package:http_parser/http_parser.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:image/image.dart' as img;
import 'package:record/record.dart' as audio_record;
import 'package:path_provider/path_provider.dart';
import 'package:camera/camera.dart' as camera;
import 'native_media.dart';
import 'package:http/http.dart' as http;
import 'package:livekit_client/livekit_client.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;
import 'feature_hub.dart';

const apiBase = String.fromEnvironment('KHRAM_API_BASE_URL', defaultValue: 'https://khram-chat-production.up.railway.app');

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const KhramApp());
}

class Api {
  static const storage = FlutterSecureStorage();
  static String? token;
  static Uri uri(String path) => Uri.parse(apiBase + path);
  static Future<Map<String, dynamic>> post(String path, Map<String, dynamic> body, {bool auth = false}) async {
    final headers = <String, String>{'Content-Type': 'application/json'};
    if (auth && token != null) headers['Authorization'] = 'Bearer ' + token!;
    final r = await http.post(uri(path), headers: headers, body: jsonEncode(body)).timeout(const Duration(seconds: 25));
    final data = r.body.isEmpty ? <String, dynamic>{} : (jsonDecode(r.body) as Map).cast<String, dynamic>();
    if (r.statusCode < 200 || r.statusCode >= 300) throw Exception(data['error'] ?? 'Ошибка сервера: ' + r.statusCode.toString());
    return data;
  }
  static Future<Map<String, dynamic>> get(String path, {bool auth = false}) async {
    final headers = <String, String>{};
    if (auth && token != null) headers['Authorization'] = 'Bearer ' + token!;
    final r = await http.get(uri(path), headers: headers).timeout(const Duration(seconds: 20));
    final data = r.body.isEmpty ? <String, dynamic>{} : (jsonDecode(r.body) as Map).cast<String, dynamic>();
    if (r.statusCode < 200 || r.statusCode >= 300) throw Exception(data['error'] ?? 'Ошибка сервера: ' + r.statusCode.toString());
    return data;
  }
  static Future<Map<String, dynamic>> uploadFile(String fileName, Uint8List bytes) async {
    final request = http.MultipartRequest('POST', uri('/upload'));
    if (token != null) request.headers['Authorization'] = 'Bearer ' + token!;
    request.files.add(http.MultipartFile.fromBytes('file', bytes, filename: fileName));
    final streamed = await request.send().timeout(const Duration(minutes: 3));
    final response = await http.Response.fromStream(streamed);
    final data = response.body.isEmpty ? <String, dynamic>{} : (jsonDecode(response.body) as Map).cast<String, dynamic>();
    if (response.statusCode < 200 || response.statusCode >= 300) throw Exception(data['error'] ?? 'Не удалось загрузить файл.');
    return data;
  }
  static Future<Map<String, dynamic>> uploadSticker(String name, String fileName, String mime, Uint8List bytes) async {
    final request = http.MultipartRequest('POST', uri('/api/stickers'));
    if (token != null) request.headers['Authorization'] = 'Bearer ' + token!;
    request.fields['name'] = name;
    request.files.add(http.MultipartFile.fromBytes('image', bytes, filename: fileName, contentType: MediaType.parse(mime)));
    final streamed = await request.send().timeout(const Duration(minutes: 2));
    final response = await http.Response.fromStream(streamed);
    final data = response.body.isEmpty ? <String, dynamic>{} : (jsonDecode(response.body) as Map).cast<String, dynamic>();
    if (response.statusCode < 200 || response.statusCode >= 300) throw Exception(data['error'] ?? 'Не удалось сохранить стикер.');
    return data;
  }
  static Future<Map<String, dynamic>> put(String path, Map<String, dynamic> body, {bool auth = false}) async {
    final headers = <String, String>{'Content-Type': 'application/json'};
    if (auth && token != null) headers['Authorization'] = 'Bearer ' + token!;
    final r = await http.put(uri(path), headers: headers, body: jsonEncode(body)).timeout(const Duration(seconds: 25));
    final data = r.body.isEmpty ? <String, dynamic>{} : (jsonDecode(r.body) as Map).cast<String, dynamic>();
    if (r.statusCode < 200 || r.statusCode >= 300) throw Exception(data['error'] ?? 'Ошибка сервера: ' + r.statusCode.toString());
    return data;
  }
  static Future<Map<String, dynamic>> patch(String path, Map<String, dynamic> body, {bool auth = false}) async {
    final headers = <String, String>{'Content-Type': 'application/json'};
    if (auth && token != null) headers['Authorization'] = 'Bearer ' + token!;
    final r = await http.patch(uri(path), headers: headers, body: jsonEncode(body)).timeout(const Duration(seconds: 25));
    final data = r.body.isEmpty ? <String, dynamic>{} : (jsonDecode(r.body) as Map).cast<String, dynamic>();
    if (r.statusCode < 200 || r.statusCode >= 300) throw Exception(data['error'] ?? 'Ошибка сервера: ' + r.statusCode.toString());
    return data;
  }
  static Future<Map<String, dynamic>> delete(String path, {bool auth = false}) async {
    final headers = <String, String>{};
    if (auth && token != null) headers['Authorization'] = 'Bearer ' + token!;
    final r = await http.delete(uri(path), headers: headers).timeout(const Duration(seconds: 25));
    final data = r.body.isEmpty ? <String, dynamic>{} : (jsonDecode(r.body) as Map).cast<String, dynamic>();
    if (r.statusCode < 200 || r.statusCode >= 300) throw Exception(data['error'] ?? 'Ошибка сервера: ' + r.statusCode.toString());
    return data;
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

class Messenger extends StatefulWidget {
  const Messenger({super.key});
  @override
  State<Messenger> createState() => _MessengerState();
}
class _MessengerState extends State<Messenger> {
  io.Socket? socket;
  Map<String, dynamic> profile = {};
  List<Map<String, dynamic>> contacts = [], groups = [], messages = [];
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

  bool get desktopPlatform => defaultTargetPlatform == TargetPlatform.windows ||
      defaultTargetPlatform == TargetPlatform.linux || defaultTargetPlatform == TargetPlatform.macOS;
  @override
  void initState() { super.initState(); connect(); }
  @override
  void dispose() { voiceTimer?.cancel(); voiceRecorder?.dispose(); socket?.dispose(); input.dispose(); super.dispose(); }

  List<Map<String, dynamic>> maps(dynamic value) => value is List
    ? value.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList()
    : <Map<String, dynamic>>[];

  void connect() async {
    try { profile = (await Api.get('/api/auth/me', auth: true))['user'] as Map<String, dynamic>; }
    catch (e) { if (mounted) setState(() { loading = false; error = e.toString(); }); return; }
    final s = io.io(apiBase, <String, dynamic>{
      'transports': ['websocket'], 'autoConnect': false, 'auth': {'token': Api.token}, 'reconnection': true,
    });
    socket = s;
    s.onConnect((_) { s.emit('register'); if (mounted) setState(() { loading = false; error = null; }); });
    s.onConnectError((e) { if (mounted) setState(() { loading = false; error = 'Нет соединения: ' + e.toString(); }); });
    s.on('my-contacts', (d) { if (mounted) setState(() => contacts = maps(d)); });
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
        if (active != null && active!['id'] == group['id']) active = {...active!, 'name': group['name']};
      });
    });
    s.on('unread-counts', (d) { if (mounted && d is Map) setState(() => unread = d.map((k,v) => MapEntry(k.toString(), (v as num).toInt()))); });
    s.on('chat-history', (d) {
      if (mounted && d is Map && active != null && d['chatId'] == active!['id']) {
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
        final uploaded = await Api.uploadFile('voice-message.m4a', bytes);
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
      if (!await voiceRecorder!.hasPermission()) {
        snack('Разреши ХРАМу доступ к микрофону.');
        return;
      }
      final directory = await getTemporaryDirectory();
      final path = directory.path + '/khram-voice-' + DateTime.now().microsecondsSinceEpoch.toString() + '.m4a';
      await voiceRecorder!.start(
        const audio_record.RecordConfig(
          encoder: audio_record.AudioEncoder.aacLc,
          bitRate: 64000,
          sampleRate: 24000,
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
    if (desktopPlatform) {
      snack('Запись видеокружков с камеры пока доступна на Android и iPhone.');
      return;
    }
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
  }
  Future<void> findUid() async {
    final c = TextEditingController();
    var mode = 0;
    final query = await showDialog<Map<String, dynamic>>(context: context, builder: (ctx) => StatefulBuilder(
      builder: (ctx, refresh) => AlertDialog(
        title: const Text('Найти контакт'),
        content: Column(mainAxisSize: MainAxisSize.min, children: [
          SegmentedButton<int>(
            segments: const [
              ButtonSegment(value: 0, label: Text('UID'), icon: Icon(Icons.fingerprint)),
              ButtonSegment(value: 1, label: Text('Телефон'), icon: Icon(Icons.phone)),
            ],
            selected: {mode},
            onSelectionChanged: (value) => refresh(() => mode = value.first),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: c,
            keyboardType: mode == 1 ? TextInputType.phone : TextInputType.text,
            decoration: InputDecoration(
              hintText: mode == 1 ? '+79990000000' : 'user-...',
              labelText: mode == 1 ? 'Номер в международном формате' : 'UID пользователя',
            ),
          ),
          if (mode == 1) const Padding(
            padding: EdgeInsets.only(top: 8),
            child: Text('Найти по номеру можно только пользователей, которые разрешили такой поиск.',
              style: TextStyle(fontSize: 12, color: Colors.white60)),
          ),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Отмена')),
          FilledButton(onPressed: () => Navigator.pop(ctx, {'mode': mode, 'value': c.text.trim()}), child: const Text('Найти')),
        ],
      ),
    ));
    c.dispose();
    if (query == null) return;
    final value = (query['value'] ?? '').toString().trim();
    if (value.isEmpty) return;
    if (query['mode'] == 0) {
      socket?.once('uid-search-result', (d) {
        if (!mounted || d is! Map || d['user'] == null) { snack('Пользователь не найден'); return; }
        final u = Map<String, dynamic>.from(d['user'] as Map);
        open({'id': u['uid'], 'name': u['name'], 'isGroup': false});
      });
      socket?.once('uid-search-error', (d) => snack(d is Map ? d['error'].toString() : 'Ошибка поиска'));
      socket?.emit('find-user-by-uid', {'uid': value});
      return;
    }
    final normalized = value.replaceAll(RegExp(r'[\s()-]'), '');
    if (!RegExp(r'^\+[1-9]\d{7,14}$').hasMatch(normalized)) {
      snack('Укажи номер в международном формате, например +79990000000');
      return;
    }
    socket?.once('contacts-synced', (d) {
      if (!mounted) return;
      final found = maps(d);
      if (found.isEmpty) { snack('Аккаунт не найден или поиск по номеру отключён'); return; }
      final user = found.first;
      open({'id': user['uid'], 'name': user['name'], 'isGroup': false});
    });
    socket?.once('phone-search-error', (d) => snack(d is Map ? d['error'].toString() : 'Ошибка поиска'));
    socket?.emit('sync-contacts', [normalized]);
  }

  Future<void> createGroup() async {
    final name = TextEditingController();
    final members = TextEditingController();
    final ok = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
      title: const Text('Создать группу'),
      content: Column(mainAxisSize: MainAxisSize.min, children: [
        TextField(controller: name, maxLength: 80, decoration: const InputDecoration(labelText: 'Название группы')),
        TextField(controller: members, maxLines: 3, decoration: const InputDecoration(labelText: 'UID участников через запятую')),
      ]),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Отмена')),
        FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Создать'))],
    ));
    if (ok == true && name.text.trim().isNotEmpty) {
      final ids = members.text.split(RegExp(r'[,;\s]+')).map((e) => e.trim()).where((e) => e.isNotEmpty).toSet().toList();
      final completer = Completer<void>();
      socket?.once('group-created', (_) { if (!completer.isCompleted) completer.complete(); });
      socket?.once('chat-error', (d) { if (!completer.isCompleted) completer.completeError(Exception(d is Map ? d['error'] : 'Не удалось создать группу')); });
      socket?.emit('create-group', {'name': name.text.trim(), 'members': ids});
      try { await completer.future.timeout(const Duration(seconds: 12)); if (mounted) snack('Группа создана'); }
      catch (e) { if (mounted) snack(e.toString().replaceFirst('Exception: ', '')); }
    }
    name.dispose(); members.dispose();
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
      await showDialog<void>(context: context, builder: (ctx) => AlertDialog(
        title: Text(details['name']?.toString() ?? 'Участники группы'),
        content: SizedBox(width: 420, height: 380, child: Column(children: [
          Text('Твоя роль: ${details['myRole'] ?? 'участник'}'),
          const SizedBox(height: 8),
          Expanded(child: ListView(children: [
            for (final member in (details['members'] as List? ?? const []).whereType<Map>())
              ListTile(
                dense: true,
                title: Text(member['name']?.toString() ?? 'Участник'),
                subtitle: Text('${member['uid']} · ${member['role']}'),
                trailing: details['myRole'] == 'owner' && member['role'] != 'owner'
                  ? PopupMenuButton<String>(onSelected: (value) {
                      socket?.emit(value == 'admin' ? 'group-set-admin' : 'group-set-admin', {
                        'groupId': groupId, 'memberUid': member['uid'], 'isAdmin': value == 'admin'
                      });
                      Navigator.pop(ctx);
                    }, itemBuilder: (_) => [
                      PopupMenuItem(value: member['role'] == 'admin' ? 'member' : 'admin', child: Text(member['role'] == 'admin' ? 'Снять администратора' : 'Назначить администратором')),
                    ])
                  : null,
              ),
          ])),
        ])),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Закрыть')),
          if (details['myRole'] == 'owner' || details['myRole'] == 'admin')
            FilledButton(onPressed: () {
              Navigator.pop(ctx);
              addGroupMembers(groupId);
            }, child: const Text('Добавить по UID')),
        ],
      ));
    } catch (e) { if (mounted) snack(e.toString().replaceFirst('Exception: ', '')); }
  }

  Future<void> addGroupMembers(String groupId) async {
    final input = TextEditingController();
    final ok = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
      title: const Text('Добавить участников'),
      content: TextField(controller: input, maxLines: 3, decoration: const InputDecoration(labelText: 'UID через запятую')),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Отмена')),
        FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Добавить'))],
    ));
    if (ok == true) {
      final ids = input.text.split(RegExp(r'[,;\s]+')).map((e) => e.trim()).where((e) => e.isNotEmpty).toSet().toList();
      socket?.emit('group-add-members', {'groupId': groupId, 'members': ids});
      snack('Запрос на добавление участников отправлен');
    }
    input.dispose();
  }

  Future<void> startCall() async {
    if (active == null || active!['isGroup'] == true) { snack('Пока доступны личные звонки; групповые добавим следующим этапом.'); return; }
    try {
      final result = await Api.post('/api/livekit/calls', {'targetUid': active!['id']}, auth: true);
      callId = result['callId'].toString(); caller = active!['name']?.toString() ?? 'Контакт'; outgoing = true;
      if (mounted) setState(() {});
      snack('Вызываем ' + caller!);
    } catch (e) { snack(e.toString().replaceFirst('Exception: ', '')); }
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
    try {
      final data = await Api.post('/api/livekit/token', {'callId': id}, auth: true);
      final room = Room();
      await room.connect(data['url'].toString(), data['token'].toString());
      await room.localParticipant?.setMicrophoneEnabled(true);
      await room.localParticipant?.setCameraEnabled(true);
      if (!mounted) { await room.disconnect(); return; }
      await Navigator.push(context, MaterialPageRoute(builder: (_) => CallPage(room: room, title: caller ?? 'Звонок')));
      await room.disconnect();
      socket?.emit('livekit-call-end', {'callId': id});
      if (mounted) setState(() { callId = null; caller = null; });
    } catch (e) { snack('Ошибка звонка: ' + e.toString()); }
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

  Widget settingsPage() => ListView(padding: const EdgeInsets.all(24), children: [
    const Text('Настройки приложения', style: TextStyle(fontSize: 22, fontWeight: FontWeight.bold)),
    const SizedBox(height: 16),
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
      ...contacts.map((c) => {'id': c['uid'], 'name': c['name'], 'isGroup': false}),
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
              return ListTile(
                leading: CircleAvatar(child: Icon(c['isGroup'] == true ? Icons.groups : Icons.person)),
                title: Text(c['name']?.toString() ?? 'Контакт'),
                subtitle: Text(c['isGroup'] == true ? 'Группа' : id, maxLines: 1, overflow: TextOverflow.ellipsis),
                trailing: (unread[id] ?? 0) > 0 ? CircleAvatar(radius: 12, child: Text(unread[id].toString(), style: const TextStyle(fontSize: 11))) : null,
                onTap: () => open(c),
              );
            },
          )),
    ]);
  }
  Future<void> messageActions(Map<String, dynamic> message) async {
    final mine = message['senderUid'] == profile['uid'];
    final choice = await showModalBottomSheet<String>(context: context, builder: (ctx) => SafeArea(child: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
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
    if (choice.startsWith('react:')) {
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
      if (active?['isGroup'] == true) IconButton(onPressed: manageGroup, icon: const Icon(Icons.group), tooltip: 'Участники группы'),
      if (active?['isGroup'] != true) IconButton(onPressed: startCall, icon: const Icon(Icons.call, color: Colors.amber)),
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
        final reactions = (m['reactions'] as List? ?? const []).whereType<Map>().toList();
        return Align(alignment: mine ? Alignment.centerRight : Alignment.centerLeft, child: GestureDetector(
          onLongPress: () => messageActions(m),
          child: Container(
            constraints: const BoxConstraints(maxWidth: 320), margin: const EdgeInsets.symmetric(vertical: 4),
            padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 9),
            decoration: BoxDecoration(color: mine ? const Color(0xFF4A3516) : const Color(0xFF1B2635), borderRadius: BorderRadius.circular(14)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              if (m['type'] == 'image' && (m['content']?.toString().startsWith('http') ?? false))
                ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.network(m['content'].toString(), width: 240, height: 190, fit: BoxFit.cover,
                  errorBuilder: (_, __, ___) => const Text('Не удалось загрузить изображение'))),
              if ((m['type'] == 'gif' || m['isSticker'] == true) && (m['content']?.toString().startsWith('http') ?? false))
                ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.network(m['content'].toString(), width: 220, height: 190, fit: BoxFit.contain,
                  errorBuilder: (_, __, ___) => const Text('Не удалось загрузить анимацию'))),
              if (m['type'] == 'file' && m['isSticker'] != true) Row(mainAxisSize: MainAxisSize.min, children: [
                const Icon(Icons.insert_drive_file_outlined, size: 20),
                const SizedBox(width: 8),
                Flexible(child: Text(m['fileName']?.toString() ?? 'Файл', maxLines: 2, overflow: TextOverflow.ellipsis)),
              ]),
              if (m['type'] == 'audio' && (m['content']?.toString().startsWith('http') ?? false))
                KhramVoicePlayer(url: m['content'].toString()),
              if (m['type'] == 'circle' && (m['content']?.toString().startsWith('http') ?? false))
                KhramVideoNotePlayer(url: m['content'].toString()),
              if (m['type'] != 'image' && m['type'] != 'file' && m['type'] != 'gif' && m['type'] != 'audio' && m['type'] != 'circle' && m['isSticker'] != true) Text(m['content']?.toString() ?? ''),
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
  const CallPage({super.key, required this.room, required this.title});
  final Room room;
  final String title;
  @override
  State<CallPage> createState() => _CallPageState();
}
class _CallPageState extends State<CallPage> {
  bool mic = true, camera = true;

  @override
  void initState() {
    super.initState();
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
    super.dispose();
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
      VideoTrack? track;
      for (final publication in local.videoTrackPublications) {
        if (publication.track is VideoTrack) { track = publication.track as VideoTrack; break; }
      }
      tiles.add(_participantTile('Вы', track));
    }
    for (final participant in widget.room.remoteParticipants.values) {
      VideoTrack? track;
      for (final publication in participant.videoTrackPublications) {
        if (publication.track is VideoTrack) { track = publication.track as VideoTrack; break; }
      }
      tiles.add(_participantTile(participant.name.isNotEmpty ? participant.name : 'Участник', track));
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
      Padding(padding: const EdgeInsets.all(24), child: Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
        IconButton.filled(onPressed: () async { mic = !mic; await widget.room.localParticipant?.setMicrophoneEnabled(mic); setState(() {}); }, icon: Icon(mic ? Icons.mic : Icons.mic_off)),
        IconButton.filled(onPressed: () async { camera = !camera; await widget.room.localParticipant?.setCameraEnabled(camera); setState(() {}); }, icon: Icon(camera ? Icons.videocam : Icons.videocam_off)),
        IconButton.filled(style: IconButton.styleFrom(backgroundColor: Colors.red), onPressed: () => Navigator.pop(context), icon: const Icon(Icons.call_end)),
      ])),
    ]),
  );
}
).hasMatch(normalized)) {
      snack('Укажи номер в международном формате, например +79990000000');
      return;
    }
    socket?.once('contacts-synced', (d) {
      if (!mounted) return;
      final found = maps(d);
      if (found.isEmpty) { snack('Аккаунт не найден или поиск по номеру отключён'); return; }
      final user = found.first;
      open({'id': user['uid'], 'name': user['name'], 'isGroup': false});
    });
    socket?.once('phone-search-error', (d) => snack(d is Map ? d['error'].toString() : 'Ошибка поиска'));
    socket?.emit('sync-contacts', [normalized]);
  }
  Future<void> createGroup() async {
    final name = TextEditingController();
    final members = TextEditingController();
    final ok = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
      title: const Text('Создать группу'),
      content: Column(mainAxisSize: MainAxisSize.min, children: [
        TextField(controller: name, maxLength: 80, decoration: const InputDecoration(labelText: 'Название группы')),
        TextField(controller: members, maxLines: 3, decoration: const InputDecoration(labelText: 'UID участников через запятую')),
      ]),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Отмена')),
        FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Создать'))],
    ));
    if (ok == true && name.text.trim().isNotEmpty) {
      final ids = members.text.split(RegExp(r'[,;\s]+')).map((e) => e.trim()).where((e) => e.isNotEmpty).toSet().toList();
      final completer = Completer<void>();
      socket?.once('group-created', (_) { if (!completer.isCompleted) completer.complete(); });
      socket?.once('chat-error', (d) { if (!completer.isCompleted) completer.completeError(Exception(d is Map ? d['error'] : 'Не удалось создать группу')); });
      socket?.emit('create-group', {'name': name.text.trim(), 'members': ids});
      try { await completer.future.timeout(const Duration(seconds: 12)); if (mounted) snack('Группа создана'); }
      catch (e) { if (mounted) snack(e.toString().replaceFirst('Exception: ', '')); }
    }
    name.dispose(); members.dispose();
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
      await showDialog<void>(context: context, builder: (ctx) => AlertDialog(
        title: Text(details['name']?.toString() ?? 'Участники группы'),
        content: SizedBox(width: 420, height: 380, child: Column(children: [
          Text('Твоя роль: ${details['myRole'] ?? 'участник'}'),
          const SizedBox(height: 8),
          Expanded(child: ListView(children: [
            for (final member in (details['members'] as List? ?? const []).whereType<Map>())
              ListTile(
                dense: true,
                title: Text(member['name']?.toString() ?? 'Участник'),
                subtitle: Text('${member['uid']} · ${member['role']}'),
                trailing: details['myRole'] == 'owner' && member['role'] != 'owner'
                  ? PopupMenuButton<String>(onSelected: (value) {
                      socket?.emit(value == 'admin' ? 'group-set-admin' : 'group-set-admin', {
                        'groupId': groupId, 'memberUid': member['uid'], 'isAdmin': value == 'admin'
                      });
                      Navigator.pop(ctx);
                    }, itemBuilder: (_) => [
                      PopupMenuItem(value: member['role'] == 'admin' ? 'member' : 'admin', child: Text(member['role'] == 'admin' ? 'Снять администратора' : 'Назначить администратором')),
                    ])
                  : null,
              ),
          ])),
        ])),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Закрыть')),
          if (details['myRole'] == 'owner' || details['myRole'] == 'admin')
            FilledButton(onPressed: () {
              Navigator.pop(ctx);
              addGroupMembers(groupId);
            }, child: const Text('Добавить по UID')),
        ],
      ));
    } catch (e) { if (mounted) snack(e.toString().replaceFirst('Exception: ', '')); }
  }

  Future<void> addGroupMembers(String groupId) async {
    final input = TextEditingController();
    final ok = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
      title: const Text('Добавить участников'),
      content: TextField(controller: input, maxLines: 3, decoration: const InputDecoration(labelText: 'UID через запятую')),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Отмена')),
        FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Добавить'))],
    ));
    if (ok == true) {
      final ids = input.text.split(RegExp(r'[,;\s]+')).map((e) => e.trim()).where((e) => e.isNotEmpty).toSet().toList();
      socket?.emit('group-add-members', {'groupId': groupId, 'members': ids});
      snack('Запрос на добавление участников отправлен');
    }
    input.dispose();
  }

  Future<void> startCall() async {
    if (active == null || active!['isGroup'] == true) { snack('Пока доступны личные звонки; групповые добавим следующим этапом.'); return; }
    try {
      final result = await Api.post('/api/livekit/calls', {'targetUid': active!['id']}, auth: true);
      callId = result['callId'].toString(); caller = active!['name']?.toString() ?? 'Контакт'; outgoing = true;
      if (mounted) setState(() {});
      snack('Вызываем ' + caller!);
    } catch (e) { snack(e.toString().replaceFirst('Exception: ', '')); }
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
    try {
      final data = await Api.post('/api/livekit/token', {'callId': id}, auth: true);
      final room = Room();
      await room.connect(data['url'].toString(), data['token'].toString());
      await room.localParticipant?.setMicrophoneEnabled(true);
      await room.localParticipant?.setCameraEnabled(true);
      if (!mounted) { await room.disconnect(); return; }
      await Navigator.push(context, MaterialPageRoute(builder: (_) => CallPage(room: room, title: caller ?? 'Звонок')));
      await room.disconnect();
      socket?.emit('livekit-call-end', {'callId': id});
      if (mounted) setState(() { callId = null; caller = null; });
    } catch (e) { snack('Ошибка звонка: ' + e.toString()); }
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
          if (selectedTab == 0) IconButton(onPressed: findUid, icon: const Icon(Icons.person_search), tooltip: 'Найти по UID'),
          if (selectedTab == 0) IconButton(onPressed: createGroup, icon: const Icon(Icons.group_add), tooltip: 'Создать группу'),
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
    final ok = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
      title: const Text('Изменить профиль'),
      content: Column(mainAxisSize: MainAxisSize.min, children: [
        TextField(controller: name, maxLength: 40, decoration: const InputDecoration(labelText: 'Имя')),
        TextField(controller: phone, keyboardType: TextInputType.phone, decoration: const InputDecoration(labelText: 'Телефон (+код страны)')),
      ]),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Отмена')),
        FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Сохранить')),
      ],
    ));
    if (ok == true) {
      try {
        final result = await Api.patch('/api/auth/profile', {
          'username': name.text.trim(),
          'phone': phone.text.trim(),
          'avatar': profile['avatar']?.toString() ?? '',
          'phoneSearchEnabled': profile['phoneSearchEnabled'] == true,
        }, auth: true);
        if (mounted) setState(() => profile = Map<String, dynamic>.from(result['user'] as Map));
        if (mounted) snack('Профиль сохранён');
      } catch (e) { snack(e.toString().replaceFirst('Exception: ', '')); }
    }
    name.dispose(); phone.dispose();
  }

  Widget profilePage() => ListView(padding: const EdgeInsets.all(24), children: [
    Center(child: Column(children: [
      CircleAvatar(radius: 42, child: Text(
        (profile['name'] ?? profile['username'] ?? 'Х').toString().characters.first.toUpperCase(),
        style: const TextStyle(fontSize: 30, fontWeight: FontWeight.bold))),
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
    FilledButton.icon(onPressed: editProfile, icon: const Icon(Icons.edit), label: const Text('Изменить профиль')),
    const SizedBox(height: 8),
    OutlinedButton.icon(onPressed: () {
      Navigator.push(context, MaterialPageRoute(builder: (_) => const KhramPersonalRoomPage()));
    }, icon: const Icon(Icons.auto_awesome), label: const Text('Моя личная комната')),
    const SizedBox(height: 8),
    FilledButton.tonalIcon(onPressed: logout, icon: const Icon(Icons.logout), label: const Text('Выйти из аккаунта')),
  ]);

  Widget settingsPage() => ListView(padding: const EdgeInsets.all(24), children: [
    const Text('Настройки приложения', style: TextStyle(fontSize: 22, fontWeight: FontWeight.bold)),
    const SizedBox(height: 16),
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
      ...contacts.map((c) => {'id': c['uid'], 'name': c['name'], 'isGroup': false}),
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
              return ListTile(
                leading: CircleAvatar(child: Icon(c['isGroup'] == true ? Icons.groups : Icons.person)),
                title: Text(c['name']?.toString() ?? 'Контакт'),
                subtitle: Text(c['isGroup'] == true ? 'Группа' : id, maxLines: 1, overflow: TextOverflow.ellipsis),
                trailing: (unread[id] ?? 0) > 0 ? CircleAvatar(radius: 12, child: Text(unread[id].toString(), style: const TextStyle(fontSize: 11))) : null,
                onTap: () => open(c),
              );
            },
          )),
    ]);
  }
  Future<void> messageActions(Map<String, dynamic> message) async {
    final mine = message['senderUid'] == profile['uid'];
    final choice = await showModalBottomSheet<String>(context: context, builder: (ctx) => SafeArea(child: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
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
    if (choice.startsWith('react:')) {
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
      if (active?['isGroup'] == true) IconButton(onPressed: manageGroup, icon: const Icon(Icons.group), tooltip: 'Участники группы'),
      if (active?['isGroup'] != true) IconButton(onPressed: startCall, icon: const Icon(Icons.call, color: Colors.amber)),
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
        final reactions = (m['reactions'] as List? ?? const []).whereType<Map>().toList();
        return Align(alignment: mine ? Alignment.centerRight : Alignment.centerLeft, child: GestureDetector(
          onLongPress: () => messageActions(m),
          child: Container(
            constraints: const BoxConstraints(maxWidth: 320), margin: const EdgeInsets.symmetric(vertical: 4),
            padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 9),
            decoration: BoxDecoration(color: mine ? const Color(0xFF4A3516) : const Color(0xFF1B2635), borderRadius: BorderRadius.circular(14)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              if (m['type'] == 'image' && (m['content']?.toString().startsWith('http') ?? false))
                ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.network(m['content'].toString(), width: 240, height: 190, fit: BoxFit.cover,
                  errorBuilder: (_, __, ___) => const Text('Не удалось загрузить изображение'))),
              if ((m['type'] == 'gif' || m['isSticker'] == true) && (m['content']?.toString().startsWith('http') ?? false))
                ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.network(m['content'].toString(), width: 220, height: 190, fit: BoxFit.contain,
                  errorBuilder: (_, __, ___) => const Text('Не удалось загрузить анимацию'))),
              if (m['type'] == 'file' && m['isSticker'] != true) Row(mainAxisSize: MainAxisSize.min, children: [
                const Icon(Icons.insert_drive_file_outlined, size: 20),
                const SizedBox(width: 8),
                Flexible(child: Text(m['fileName']?.toString() ?? 'Файл', maxLines: 2, overflow: TextOverflow.ellipsis)),
              ]),
              if (m['type'] != 'image' && m['type'] != 'file' && m['type'] != 'gif' && m['isSticker'] != true) Text(m['content']?.toString() ?? ''),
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
    SafeArea(top: false, child: Padding(padding: const EdgeInsets.fromLTRB(10, 6, 10, 10), child: Row(children: [
      IconButton(onPressed: openMediaCatalog, tooltip: 'GIF и стикеры', icon: const Icon(Icons.gif_box_outlined)),
      IconButton(onPressed: attachFile, tooltip: 'Прикрепить файл', icon: const Icon(Icons.attach_file)),
      Expanded(child: TextField(controller: input, minLines: 1, maxLines: 5, onSubmitted: (_) => send(),
        decoration: const InputDecoration(hintText: 'Сообщение…', contentPadding: EdgeInsets.symmetric(horizontal: 14, vertical: 12)))),
      const SizedBox(width: 8), IconButton.filled(onPressed: send, icon: const Icon(Icons.send)),
    ]))),
  ]);
}

class CallPage extends StatefulWidget {
  const CallPage({super.key, required this.room, required this.title});
  final Room room;
  final String title;
  @override
  State<CallPage> createState() => _CallPageState();
}
class _CallPageState extends State<CallPage> {
  bool mic = true, camera = true;

  @override
  void initState() {
    super.initState();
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
    super.dispose();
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
      VideoTrack? track;
      for (final publication in local.videoTrackPublications) {
        if (publication.track is VideoTrack) { track = publication.track as VideoTrack; break; }
      }
      tiles.add(_participantTile('Вы', track));
    }
    for (final participant in widget.room.remoteParticipants.values) {
      VideoTrack? track;
      for (final publication in participant.videoTrackPublications) {
        if (publication.track is VideoTrack) { track = publication.track as VideoTrack; break; }
      }
      tiles.add(_participantTile(participant.name.isNotEmpty ? participant.name : 'Участник', track));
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
      Padding(padding: const EdgeInsets.all(24), child: Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
        IconButton.filled(onPressed: () async { mic = !mic; await widget.room.localParticipant?.setMicrophoneEnabled(mic); setState(() {}); }, icon: Icon(mic ? Icons.mic : Icons.mic_off)),
        IconButton.filled(onPressed: () async { camera = !camera; await widget.room.localParticipant?.setCameraEnabled(camera); setState(() {}); }, icon: Icon(camera ? Icons.videocam : Icons.videocam_off)),
        IconButton.filled(style: IconButton.styleFrom(backgroundColor: Colors.red), onPressed: () => Navigator.pop(context), icon: const Icon(Icons.call_end)),
      ])),
    ]),
  );
}
