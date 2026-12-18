/*
  wattspy - INA219 current logger for the "Watt are you browsing?" project.

  Sits between a USB charger and YOUR phone, measures the current on VBUS and
  streams it to the computer as text lines:  <micros>,<current_mA>

  Board  : Arduino Nano / Uno (any 5 V Arduino works, ESP32 too with SDA/SCL pins changed)
  Sensor : INA219 breakout with its usual 0.1 ohm shunt (max ~1.6 A with the gain used here)
  Wiring : see README  (INA219 VIN+ <- charger VBUS, VIN- -> phone VBUS, GNDs together)

  The library-free register access below is ~3x faster than the Adafruit library,
  which matters because we want ~500 samples per second.
*/
#include <Wire.h>

const uint8_t  INA219_ADDR   = 0x40;
const uint32_t SAMPLE_US     = 2000;     // 500 Hz, must match --fs on the computer side
const float    SHUNT_OHMS    = 0.1;

// CONFIG register (0x00):
//  BRNG=0 (16 V) | PG=/4 (+-160 mV -> 1.6 A) | BADC=9 bit | SADC=12 bit 532 us | MODE=shunt continuous
const uint16_t CONFIG = (0 << 13) | (2 << 11) | (0x0 << 7) | (0x3 << 3) | 0x5;

void writeReg(uint8_t reg, uint16_t value) {
  Wire.beginTransmission(INA219_ADDR);
  Wire.write(reg);
  Wire.write(value >> 8);
  Wire.write(value & 0xFF);
  Wire.endTransmission();
}

int16_t readReg(uint8_t reg) {
  Wire.beginTransmission(INA219_ADDR);
  Wire.write(reg);
  Wire.endTransmission(false);
  Wire.requestFrom(INA219_ADDR, (uint8_t)2);
  return (int16_t)((Wire.read() << 8) | Wire.read());
}

void setup() {
  Serial.begin(500000);
  Wire.begin();
  Wire.setClock(400000);                 // I2C fast mode
  writeReg(0x00, 0x8000);                // reset
  delay(5);
  writeReg(0x00, CONFIG);
  Serial.println(F("# wattspy INA219 logger ready: micros,current_mA"));
}

void loop() {
  static uint32_t next = micros();
  while ((int32_t)(micros() - next) < 0) { }
  next += SAMPLE_US;

  int16_t raw = readReg(0x01);           // shunt voltage, LSB = 10 uV
  float shunt_mV = raw * 0.01;
  float current_mA = shunt_mV / SHUNT_OHMS;

  Serial.print(micros());
  Serial.print(',');
  Serial.println(current_mA, 1);
}
