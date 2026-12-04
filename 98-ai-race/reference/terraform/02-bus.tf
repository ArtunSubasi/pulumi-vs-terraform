# Wave 2: custom event bus + rule (target comes in wave 3)

resource "aws_cloudwatch_event_bus" "bus" {
  name = "${local.prefix}bus"
}

resource "aws_cloudwatch_event_rule" "rule" {
  name           = "${local.prefix}rule"
  event_bus_name = aws_cloudwatch_event_bus.bus.name
  event_pattern = jsonencode({
    source = ["race.api"]
  })
}
