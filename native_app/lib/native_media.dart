import 'package:flutter/material.dart';
import 'package:camera/camera.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:audioplayers/audioplayers.dart';
import 'package:video_player/video_player.dart';

class KhramQrScannerPage extends StatefulWidget {
  const KhramQrScannerPage({super.key});
  @override
  State<KhramQrScannerPage> createState() => _KhramQrScannerPageState();
}

class _KhramQrScannerPageState extends State<KhramQrScannerPage> {
  bool handled = false;
  String? error;

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Сканировать QR-код')),
    body: Column(children: [
      const Padding(padding: EdgeInsets.all(16), child: Text('Наведи камеру на QR-код пользователя ХРАМа.')),
      Expanded(child: Center(child: AspectRatio(
        aspectRatio: 1,
        child: ClipRRect(
          borderRadius: BorderRadius.circular(20),
          child: MobileScanner(
            onDetect: (capture) {
              if (handled) return;
              for (final barcode in capture.barcodes) {
                final value = barcode.rawValue?.trim() ?? '';
                if (RegExp(r'^user-[0-9a-f-]{36}$', caseSensitive: false).hasMatch(value)) {
                  handled = true;
                  Navigator.of(context).pop(value);
                  return;
                }
              }
              if (capture.barcodes.isNotEmpty && mounted) {
                setState(() => error = 'Это не QR-код пользователя ХРАМа.');
              }
            },
            errorBuilder: (context, scanError, child) => Center(
              child: Padding(
                padding: const EdgeInsets.all(20),
                child: Text('Не удалось запустить камеру: ' + scanError.errorCode.name),
              ),
            ),
          ),
        ),
      ))),
      if (error != null) Padding(padding: const EdgeInsets.all(12), child: Text(error!, style: const TextStyle(color: Colors.orangeAccent))),
      const SizedBox(height: 16),
    ]),
  );
}

class KhramVideoNotePage extends StatefulWidget {
  const KhramVideoNotePage({super.key});
  @override
  State<KhramVideoNotePage> createState() => _KhramVideoNotePageState();
}

class _KhramVideoNotePageState extends State<KhramVideoNotePage> {
  CameraController? controller;
  bool starting = true;
  bool recording = false;
  String? error;
  int seconds = 0;
  bool front = true;

  @override
  void initState() {
    super.initState();
    _initCamera();
  }

  Future<void> _initCamera() async {
    try {
      final cameras = await availableCameras();
      if (cameras.isEmpty) throw Exception('Камера не найдена.');
      final selected = cameras.firstWhere(
        (camera) => camera.lensDirection == (front ? CameraLensDirection.front : CameraLensDirection.back),
        orElse: () => cameras.first,
      );
      final next = CameraController(selected, ResolutionPreset.low, enableAudio: true);
      await next.initialize();
      if (!mounted) { await next.dispose(); return; }
      setState(() { controller = next; starting = false; error = null; });
    } catch (e) {
      if (mounted) setState(() { starting = false; error = e.toString().replaceFirst('Exception: ', ''); });
    }
  }

  Future<void> _switchCamera() async {
    if (recording) return;
    setState(() { starting = true; front = !front; });
    final old = controller;
    controller = null;
    await old?.dispose();
    await _initCamera();
  }

  Future<void> _start() async {
    final current = controller;
    if (current == null || !current.value.isInitialized) return;
    try {
      await current.startVideoRecording();
      if (mounted) setState(() { recording = true; seconds = 0; });
      _tick();
    } catch (e) {
      if (mounted) setState(() => error = 'Не удалось начать запись: ' + e.toString());
    }
  }

  void _tick() async {
    await Future<void>.delayed(const Duration(seconds: 1));
    if (!mounted || !recording) return;
    if (seconds >= 59) {
      await _finish();
      return;
    }
    setState(() => seconds++);
    _tick();
  }

  Future<void> _finish() async {
    final current = controller;
    if (current == null || !recording) return;
    setState(() => recording = false);
    try {
      final file = await current.stopVideoRecording();
      if (mounted) Navigator.of(context).pop(file);
    } catch (e) {
      if (mounted) setState(() => error = 'Не удалось сохранить видеокружок: ' + e.toString());
    }
  }

  @override
  void dispose() {
    if (recording && controller != null) {
      controller!.stopVideoRecording().catchError((_) => XFile(''));
    }
    controller?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Видеокружок')),
    body: SafeArea(child: Column(children: [
      Expanded(child: Center(child: AspectRatio(
        aspectRatio: 1,
        child: ClipOval(
          child: starting
            ? const ColoredBox(color: Colors.black, child: Center(child: CircularProgressIndicator()))
            : controller != null && controller!.value.isInitialized
              ? CameraPreview(controller!)
              : ColoredBox(color: Colors.black, child: Center(child: Text(error ?? 'Камера недоступна', textAlign: TextAlign.center))),
        ),
      ))),
      Text(recording ? 'Запись 00:' + seconds.toString().padLeft(2, '0') + ' / 01:00' : 'Запись до 60 секунд'),
      if (error != null) Padding(padding: const EdgeInsets.all(8), child: Text(error!, style: const TextStyle(color: Colors.orangeAccent))),
      Padding(padding: const EdgeInsets.all(16), child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          IconButton.filledTonal(onPressed: starting || recording ? null : _switchCamera, icon: const Icon(Icons.cameraswitch), tooltip: 'Сменить камеру'),
          const SizedBox(width: 20),
          if (!recording)
            IconButton.filled(onPressed: starting || controller == null ? null : _start, icon: const Icon(Icons.fiber_manual_record), color: Colors.red, iconSize: 32)
          else
            IconButton.filled(onPressed: _finish, icon: const Icon(Icons.stop), iconSize: 32),
          const SizedBox(width: 20),
          IconButton(onPressed: recording ? null : () => Navigator.of(context).pop(), icon: const Icon(Icons.close), tooltip: 'Отмена'),
        ],
      )),
    ])),
  );
}

class KhramVoicePlayer extends StatefulWidget {
  const KhramVoicePlayer({super.key, required this.url, this.style = 'wave'});
  final String url;
  final String style;
  @override
  State<KhramVoicePlayer> createState() => _KhramVoicePlayerState();
}

class _KhramVoicePlayerState extends State<KhramVoicePlayer> {
  late final AudioPlayer player;
  PlayerState state = PlayerState.stopped;
  Duration position = Duration.zero;
  Duration duration = Duration.zero;
  String? playbackError;

  @override
  void initState() {
    super.initState();
    player = AudioPlayer();
    player.onPlayerStateChanged.listen((value) { if (mounted) setState(() => state = value); });
    player.onPositionChanged.listen((value) { if (mounted) setState(() => position = value); });
    player.onDurationChanged.listen((value) { if (mounted) setState(() => duration = value); });
    player.onPlayerComplete.listen((_) { if (mounted) setState(() => position = Duration.zero); });
  }

  String _time(Duration value) => value.inMinutes.toString().padLeft(2, '0') + ':' + (value.inSeconds % 60).toString().padLeft(2, '0');

  Future<void> _toggle() async {
    try {
      if (state == PlayerState.playing) {
        await player.pause();
      } else if (state == PlayerState.paused) {
        await player.resume();
      } else {
        await player.play(UrlSource(widget.url));
      }
      if (mounted) setState(() => playbackError = null);
    } catch (e) {
      if (mounted) setState(() => playbackError = 'Не удалось воспроизвести аудио: ${e.toString()}');
    }
  }

  Widget _waveform() {
    const heights = [7.0, 12.0, 18.0, 10.0, 22.0, 14.0, 8.0, 17.0, 23.0, 11.0, 18.0, 9.0, 15.0];
    final progress = duration.inMilliseconds == 0 ? 0.0 :
      (position.inMilliseconds / duration.inMilliseconds).clamp(0.0, 1.0);
    return SizedBox(height: 26, child: Row(
      mainAxisAlignment: MainAxisAlignment.spaceEvenly,
      crossAxisAlignment: CrossAxisAlignment.center,
      children: List.generate(heights.length, (index) {
        final active = index / heights.length <= progress;
        if (widget.style == 'dots') {
          return Container(width: 5, height: 5, decoration: BoxDecoration(
            color: active ? Colors.amber : Colors.white30, shape: BoxShape.circle));
        }
        final height = widget.style == 'bars' ? (7.0 + (index % 4) * 4.0) : heights[index];
        return Container(width: 4, height: height, decoration: BoxDecoration(
          color: active ? Colors.amber : Colors.white30,
          borderRadius: BorderRadius.circular(4),
        ));
      }),
    ));
  }

  @override
  void dispose() {
    player.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => SizedBox(
    width: 240,
    child: Row(children: [
      IconButton(onPressed: _toggle, icon: Icon(state == PlayerState.playing ? Icons.pause_circle : Icons.play_circle), iconSize: 34),
      Expanded(child: Column(mainAxisSize: MainAxisSize.min, children: [
        _waveform(),
        Align(alignment: Alignment.centerRight, child: Text(_time(position) + ' / ' + _time(duration), style: const TextStyle(fontSize: 11))),
        if (playbackError != null) Align(alignment: Alignment.centerLeft, child: Text(playbackError!, style: const TextStyle(color: Colors.orangeAccent, fontSize: 11))),
      ])),
    ]),
  );
}

class KhramVideoNotePlayer extends StatefulWidget {
  const KhramVideoNotePlayer({super.key, required this.url});
  final String url;
  @override
  State<KhramVideoNotePlayer> createState() => _KhramVideoNotePlayerState();
}

class _KhramVideoNotePlayerState extends State<KhramVideoNotePlayer> {
  late final VideoPlayerController controller;
  bool ready = false;
  String? playbackError;

  @override
  void initState() {
    super.initState();
    controller = VideoPlayerController.networkUrl(Uri.parse(widget.url));
    controller.initialize().then((_) async {
      if (!mounted) return;
      await controller.setLooping(false);
      setState(() => ready = true);
    }).catchError((error) {
      if (mounted) setState(() => playbackError = error.toString());
    });
  }

  @override
  void dispose() {
    controller.dispose();
    super.dispose();
  }

  Future<void> _togglePlayback() async {
    try {
      if (controller.value.isPlaying) {
        await controller.pause();
      } else {
        if (controller.value.position >= controller.value.duration) {
          await controller.seekTo(Duration.zero);
        }
        await controller.play();
      }
      if (mounted) setState(() => playbackError = null);
    } catch (e) {
      if (mounted) setState(() => playbackError = e.toString());
    }
  }

  @override
  Widget build(BuildContext context) => SizedBox(
    width: 220,
    height: 250,
    child: Column(children: [
      SizedBox(
        width: 220,
        height: 220,
        child: ClipOval(child: Stack(fit: StackFit.expand, children: [
          if (ready) FittedBox(
            fit: BoxFit.cover,
            child: SizedBox(width: controller.value.size.width, height: controller.value.size.height, child: VideoPlayer(controller)),
          ) else ColoredBox(color: Colors.black, child: Center(child: playbackError != null
            ? const Icon(Icons.error_outline, color: Colors.orangeAccent, size: 34)
            : const CircularProgressIndicator())),
          Center(child: IconButton.filled(
            onPressed: !ready ? null : _togglePlayback,
            icon: Icon(controller.value.isPlaying ? Icons.pause : Icons.play_arrow),
          )),
        ])),
      ),
      if (playbackError != null)
        Padding(padding: const EdgeInsets.only(top: 5), child: Text(
          'Не удалось открыть видеокружок: ${playbackError!}',
          maxLines: 2, overflow: TextOverflow.ellipsis,
          style: const TextStyle(color: Colors.orangeAccent, fontSize: 11),
        )),
    ]),
  );
}
