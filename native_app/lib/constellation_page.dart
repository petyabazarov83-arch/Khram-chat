import 'dart:math' as math;
import 'package:flutter/material.dart';

class KhramConstellationPage extends StatelessWidget {
  const KhramConstellationPage({
    super.key,
    required this.contacts,
    required this.groups,
    required this.onOpenChat,
  });

  final List<Map<String, dynamic>> contacts;
  final List<Map<String, dynamic>> groups;
  final ValueChanged<Map<String, dynamic>> onOpenChat;

  @override
  Widget build(BuildContext context) {
    final nodes = <Map<String, dynamic>>[
      ...contacts.where((item) => item['uid'] != null && item['uid'] != 'bot-assistant').map((item) => {
        'id': item['uid'].toString(),
        'name': (item['name'] ?? 'Контакт').toString(),
        'isGroup': false,
      }),
      ...groups.where((item) => item['id'] != null).map((item) => {
        'id': item['id'].toString(),
        'name': (item['name'] ?? 'Группа').toString(),
        'isGroup': true,
      }),
    ].take(24).toList();

    return Scaffold(
      appBar: AppBar(title: const Text('Созвездие ХРАМА')),
      body: nodes.isEmpty
          ? const Center(
              child: Padding(
                padding: EdgeInsets.all(28),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.auto_awesome, size: 56, color: Colors.amber),
                    SizedBox(height: 14),
                    Text('Созвездие пока пустое', style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold)),
                    SizedBox(height: 8),
                    Text('Добавь контакты или создай группу — они появятся на карте.',
                      textAlign: TextAlign.center, style: TextStyle(color: Colors.white60)),
                  ],
                ),
              ),
            )
          : LayoutBuilder(builder: (context, constraints) {
              final width = math.min(constraints.maxWidth, 900.0);
              final height = math.max(380.0, math.min(620.0, constraints.maxHeight - 24));
              final center = Offset(width / 2, height / 2);
              final radius = math.min(width, height) * (nodes.length <= 6 ? .34 : .39);
              final points = List<Offset>.generate(nodes.length, (index) {
                final angle = (math.pi * 2 * index / nodes.length) - math.pi / 2;
                return Offset(center.dx + math.cos(angle) * radius,
                    center.dy + math.sin(angle) * radius * .78);
              });
              return Center(
                child: SizedBox(
                  width: width,
                  height: height,
                  child: Stack(
                    clipBehavior: Clip.hardEdge,
                    children: [
                      Positioned.fill(child: CustomPaint(
                        painter: _ConstellationPainter(center: center, points: points),
                      )),
                      Positioned(
                        left: center.dx - 38,
                        top: center.dy - 38,
                        child: Container(
                          width: 76,
                          height: 76,
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            color: const Color(0xFFB7791F).withValues(alpha: .22),
                            border: Border.all(color: Colors.amber, width: 2),
                            boxShadow: [BoxShadow(color: Colors.amber.withValues(alpha: .18), blurRadius: 24, spreadRadius: 8)],
                          ),
                          child: const Icon(Icons.auto_awesome, color: Colors.amber, size: 34),
                        ),
                      ),
                      for (var i = 0; i < nodes.length; i++)
                        Positioned(
                          left: (points[i].dx - 48).clamp(0.0, width - 96),
                          top: (points[i].dy - 36).clamp(0.0, height - 72),
                          child: SizedBox(
                            width: 96,
                            height: 72,
                            child: Material(
                              color: Colors.transparent,
                              child: InkWell(
                                borderRadius: BorderRadius.circular(14),
                                onTap: () => onOpenChat({
                                  'id': nodes[i]['id'],
                                  'name': nodes[i]['name'],
                                  'isGroup': nodes[i]['isGroup'],
                                }),
                                child: Column(
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  children: [
                                    Container(
                                      width: 34,
                                      height: 34,
                                      decoration: BoxDecoration(
                                        shape: BoxShape.circle,
                                        color: nodes[i]['isGroup'] == true
                                            ? Colors.lightBlueAccent.withValues(alpha: .18)
                                            : Colors.amber.withValues(alpha: .18),
                                        border: Border.all(
                                          color: nodes[i]['isGroup'] == true ? Colors.lightBlueAccent : Colors.amber,
                                        ),
                                      ),
                                      child: Icon(
                                        nodes[i]['isGroup'] == true ? Icons.groups_2 : Icons.person,
                                        size: 19,
                                        color: nodes[i]['isGroup'] == true ? Colors.lightBlueAccent : Colors.amber,
                                      ),
                                    ),
                                    const SizedBox(height: 4),
                                    Text(nodes[i]['name'].toString(), maxLines: 1,
                                      overflow: TextOverflow.ellipsis, textAlign: TextAlign.center,
                                      style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w600)),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        ),
                      Positioned(
                        left: 12, right: 12, bottom: 8,
                        child: Text(
                          'Личная карта контактов и групп · геолокация не используется · нажми на звезду, чтобы открыть чат',
                          textAlign: TextAlign.center,
                          style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Colors.white60),
                        ),
                      ),
                    ],
                  ),
                ),
              );
            }),
    );
  }
}

class _ConstellationPainter extends CustomPainter {
  const _ConstellationPainter({required this.center, required this.points});
  final Offset center;
  final List<Offset> points;

  @override
  void paint(Canvas canvas, Size size) {
    final glow = Paint()
      ..shader = RadialGradient(colors: [
        Colors.amber.withValues(alpha: .12),
        Colors.transparent,
      ]).createShader(Rect.fromCircle(center: center, radius: 115));
    canvas.drawCircle(center, 115, glow);
    final line = Paint()
      ..color = Colors.amber.withValues(alpha: .35)
      ..strokeWidth = 1.2
      ..style = PaintingStyle.stroke;
    for (final point in points) {
      canvas.drawLine(center, point, line);
    }
    final core = Paint()..color = Colors.amber.withValues(alpha: .75);
    canvas.drawCircle(center, 4, core);
  }

  @override
  bool shouldRepaint(covariant _ConstellationPainter oldDelegate) =>
      oldDelegate.center != center || oldDelegate.points != points;
}
