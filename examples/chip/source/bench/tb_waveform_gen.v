// Self-checking bench for waveform_gen, run by rocket-engine. Every expected value follows from the
// module's own description (phase += step; sawtooth = phase; triangle = 2 * phase below 128; hold).
`timescale 1ns / 1ps

module tb_waveform_gen;
  reg clk = 0;
  reg rst_n = 0;
  reg en = 0;
  reg [1:0] mode = 2'b01;
  reg [7:0] step = 8'd3;
  wire [7:0] dout;
  wire [7:0] phase_out;

  waveform_gen dut (.clk(clk), .rst_n(rst_n), .en(en), .mode(mode), .step(step), .dout(dout), .phase_out(phase_out));

  always #5 clk = ~clk;

  task check(input [7:0] got, input [7:0] want, input [8*16-1:0] what);
    if (got !== want) begin
      $display("MISMATCH %0s got=%0d want=%0d", what, got, want);
      $fatal(1, "waveform_gen mismatch");
    end
  endtask

  initial begin
    @(negedge clk);
    check(phase_out, 8'd0, "reset phase");
    check(dout, 8'd0, "reset dout");
    rst_n = 1;
    en = 1;
    repeat (4) @(negedge clk);
    check(phase_out, 8'd12, "phase");
    check(dout, 8'd9, "sawtooth");
    mode = 2'b11;
    @(negedge clk);
    check(dout, 8'd9, "hold");
    check(phase_out, 8'd15, "phase in hold");
    en = 0;
    @(negedge clk);
    check(phase_out, 8'd15, "disabled");
    en = 1;
    mode = 2'b10;
    @(negedge clk);
    check(dout, 8'd30, "triangle");
    $display("TB_PASS");
    $finish;
  end
endmodule
